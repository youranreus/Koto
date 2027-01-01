import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { parseSystemIntent } from "./system-access.ts";
import { ExternalTools } from "./system-external.ts";

function fixture(after: (fn: () => void) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "koto-external-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const view = {
    targetKey: "k",
    connected: true,
    remote: true,
    sessionId: "s",
    session: { cwd: root },
    workbench: { scope: "a".repeat(64) },
    detail: "ready",
    rows: [{ text: "[本机](http://[::1]:3000) http://localhost:3000/" }],
    machineId: "device",
    projectId: "p",
  };
  const io = {
    target: () => view,
    authorizeFile: vi.fn(async () => {}),
    open: vi.fn(async (_target: string, _bundle?: string) => {}),
    browsers: vi.fn(() => ["com.browser.test"]),
    reveal: vi.fn(),
    confirm: vi.fn(() => true),
    runTool: vi.fn(async (_command: string) => {}),
  };
  return { root, view, io, tools: new ExternalTools(root, io) };
}
test("remote links cannot target the local machine in any common representation", async ({
  onTestFinished,
}) => {
  const { tools, view, io } = fixture(onTestFinished);
  const visit = (url: string) => tools.run({ kind: "web", targetKey: "k", url });
  for (const host of [
    "localhost.",
    "test.localhost",
    "127.1",
    "127.255.0.1",
    "0x7f000001",
    "2130706433",
    "[::1]",
    "[::ffff:127.0.0.1]",
    "0.0.0.0",
    "[::]",
  ]) {
    expect((await visit(`https://${host}/`)).message).toBeTruthy();
  }
  for (const bad of [
    "file:///etc/hosts",
    "koto://machine/m",
    "https://user@example.org",
    "https:////localhost",
    "javascript:alert(1)",
  ]) {
    expect((await visit(bad)).message).toBeTruthy();
  }
  expect(io.open).not.toHaveBeenCalled();
  await visit("https://example.org");
  expect(io.open).toHaveBeenCalledWith("https://example.org/");
  view.remote = false;
  expect((await visit("http://localhost:3000/admin")).message).toBeTruthy();
  const source = parseSystemIntent({
    kind: "web",
    targetKey: "k",
    url: "http://[::1]:3000",
    assistant: true,
  });
  expect((await tools.run(source)).message).toBeTruthy();
  await visit("http://[::1]:3000");
  expect(io.open).toHaveBeenLastCalledWith("http://[::1]:3000/");
  view.targetKey = "replaced";
  expect((await visit("https://example.org")).message).toBeTruthy();
  expect(io.open).toHaveBeenCalledTimes(2);
});
test("browser preferences survive restart and fall back when uninstalled or denied", async ({
  onTestFinished,
}) => {
  const { tools, root, io } = fixture(onTestFinished);
  await tools.run({ kind: "browser", browserId: "com.browser.test" });
  const next = new ExternalTools(root, io);
  const web = { kind: "web", url: "https://example.org/", targetKey: "k" } as const;
  io.open.mockRejectedValueOnce(Error());
  await next.run(web);
  expect(io.open.mock.calls).toEqual([[web.url, "com.browser.test"], [web.url]]);
  io.browsers.mockReturnValue([]);
  await next.run(web);
  expect(io.open).toHaveBeenCalledTimes(3);
  expect(io.open).toHaveBeenLastCalledWith(web.url);
  expect(
    (await next.run({ kind: "browser", browserId: "com.apple.Terminal" })).message,
  ).toBeTruthy();
});
test("a failed browser launch cannot reopen loopback after a disconnect", async ({
  onTestFinished,
}) => {
  const { tools, view, io } = fixture(onTestFinished);
  view.remote = false;
  await tools.run({ kind: "browser", browserId: "com.browser.test" });
  io.open.mockImplementationOnce(async () => {
    view.connected = false;
    throw Error();
  });
  const url = "http://localhost:3000/";
  await tools.run({ kind: "web", targetKey: "k", url });
  expect(io.open.mock.calls).toEqual([[url, "com.browser.test"]]);
});
test("editors open only verified local session files, with a safe fallback", async ({
  onTestFinished,
}) => {
  const { tools, root, view, io } = fixture(onTestFinished);
  const file = {
    kind: "file",
    targetKey: "k",
    sessionId: "s",
    path: "file.ts",
    scope: "a".repeat(64),
    editor: "cursor",
  } as const;
  writeFileSync(join(root, file.path), "local");
  symlinkSync(tmpdir(), join(root, "escape"));
  await tools.run(file);
  view.remote = false;
  await tools.run({ ...file, sessionId: "other" });
  await tools.run({ ...file, scope: "b".repeat(64) });
  await tools.run({ ...file, path: "escape" });
  view.connected = false;
  await tools.run(file);
  expect(io.open).not.toHaveBeenCalled();
  view.connected = true;
  io.open.mockRejectedValueOnce(Error());
  await tools.run(file);
  expect(io.open.mock.calls).toEqual([
    [join(root, file.path), "com.todesktop.230313mzl4w4u92"],
    [join(root, file.path)],
  ]);
});
test("tool setup stays in Koto even after failure or cancellation", async ({ onTestFinished }) => {
  const { tools, io } = fixture(onTestFinished);
  const login = parseSystemIntent({ kind: "terminal", action: "login", harness: "codex" });
  io.confirm.mockReturnValueOnce(false);
  await tools.run(login);
  expect(io.runTool).not.toHaveBeenCalled();
  io.runTool.mockRejectedValueOnce(Error());
  expect((await tools.run(login)).message).toBeTruthy();
  expect(io.runTool).toHaveBeenCalledWith("codex login");
  expect(io.open).not.toHaveBeenCalled();
  expect(io.confirm).toHaveBeenCalledTimes(2);
  await tools.run({ kind: "privacy", pane: "disk" });
  expect(io.open).toHaveBeenCalledWith(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  );
});

test("local Markdown links with parenthesized paths authorize only the complete destination", async ({
  onTestFinished,
}) => {
  const { tools, view, io } = fixture(onTestFinished);
  view.remote = false;
  view.rows = [{ text: "[站点](http://localhost:3000/a(b))" }];
  const visit = (url: string) => tools.run({ kind: "web", targetKey: "k", url });
  expect((await visit("http://localhost:3000/a")).message).toBeTruthy();
  await visit("http://localhost:3000/a(b)");
  expect(io.open.mock.calls).toEqual([["http://localhost:3000/a(b)"]]);
});

test("Finder and editors cannot follow a redirected session root or its parent", async ({
  onTestFinished,
}) => {
  const { tools, root, view, io } = fixture(onTestFinished);
  view.remote = false;
  const file = {
    kind: "file",
    targetKey: "k",
    sessionId: "s",
    scope: view.workbench.scope,
    path: "file.ts",
    editor: "finder",
  } as const;
  const parent = join(root, "managed");
  view.session.cwd = join(parent, "branch");
  const other = join(root, "other");
  for (const path of [parent, other]) {
    mkdirSync(join(path, "branch"), { recursive: true });
    writeFileSync(join(path, "branch", "file.ts"), path);
  }
  await tools.run(file);
  expect(io.reveal).toHaveBeenCalledWith(join(view.session.cwd, file.path));
  io.reveal.mockClear();
  renameSync(parent, join(root, "original"));
  symlinkSync(other, parent);
  expect((await tools.run(file)).message).toBeTruthy();
  expect((await tools.run({ ...file, editor: "vscode" })).message).toBeTruthy();
  expect(io.open).not.toHaveBeenCalled();
  expect(io.reveal).not.toHaveBeenCalled();
});
test("denied reads and revocation during editor fallback prevent external opens", async ({
  onTestFinished,
}) => {
  const { tools, root, view, io } = fixture(onTestFinished);
  view.remote = false;
  const file = {
    kind: "file",
    targetKey: "k",
    sessionId: "s",
    scope: view.workbench.scope,
    path: "file.ts",
    editor: "vscode",
  } as const;
  writeFileSync(join(root, file.path), "local");
  io.authorizeFile.mockRejectedValueOnce(Error("revoked"));
  expect((await tools.run({ ...file, editor: "finder" })).message).toBeTruthy();
  expect(io.reveal).not.toHaveBeenCalled();
  io.open.mockImplementationOnce(async () => {
    io.authorizeFile.mockRejectedValueOnce(Error("denied"));
    throw Error("missing editor");
  });
  expect((await tools.run(file)).message).toBeTruthy();
  expect(io.open).toHaveBeenCalledTimes(1);
});

test("the checked file cannot be swapped while the Machine is answering", async ({
  onTestFinished,
}) => {
  const { tools, view, io } = fixture(onTestFinished);
  view.remote = false;
  const root = mkdtempSync("/tmp/koto-checked-");
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  view.session.cwd = root;
  const file = {
    kind: "file",
    targetKey: "k",
    sessionId: "s",
    scope: view.workbench.scope,
    path: "file.ts",
    editor: "finder",
  } as const;
  const path = join(root, file.path);
  writeFileSync(path, "first");
  await tools.run(file);
  expect(io.reveal).toHaveBeenCalledWith(realpathSync(path));
  io.reveal.mockClear();
  io.authorizeFile.mockImplementationOnce(async () => {
    renameSync(path, join(root, "old.ts"));
    writeFileSync(path, "second");
  });
  expect((await tools.run(file)).message).toBeTruthy();
  expect(io.reveal).not.toHaveBeenCalled();
});
test("a terminal can open loopback only on the verified local workspace", async ({
  onTestFinished,
}) => {
  const { tools, view, io } = fixture(onTestFinished);
  const href = "http://127.0.0.1:8888/test";
  await expect(tools.terminalWeb(href, () => true)).rejects.toThrow();
  view.remote = false;
  await expect(tools.terminalWeb(href, () => false)).rejects.toThrow();
  await expect(tools.terminalWeb("file:///tmp/blocked", () => true)).rejects.toThrow();
  expect(io.open).not.toHaveBeenCalled();
  await tools.terminalWeb(href, () => true);
  expect(io.open).toHaveBeenCalledWith(href);
});

test("directory open targets verified local workspace root and metrics reports sample", async ({
  onTestFinished,
}) => {
  const { root, view, io } = fixture(onTestFinished);
  view.remote = false;
  const sample = {
    cpuUsagePercent: 12.5,
    cpuCoreCount: 8,
    memoryUsedBytes: 8 * 1024 ** 3,
    memoryTotalBytes: 16 * 1024 ** 3,
    memoryUsagePercent: 50,
    diskUsedBytes: 100 * 1024 ** 3,
    diskTotalBytes: 500 * 1024 ** 3,
    diskUsagePercent: 20,
    diskMountPath: "/",
  };
  const toolsWithMetrics = new ExternalTools(root, { ...io, metrics: () => sample });
  expect(await toolsWithMetrics.run({ kind: "metrics" })).toEqual({ metrics: sample });

  const dirIntent = {
    kind: "directory" as const,
    targetKey: "k",
    sessionId: "s",
    scope: view.workbench.scope,
    editor: "cursor" as const,
  };
  expect(parseSystemIntent(dirIntent)).toEqual(dirIntent);
  await toolsWithMetrics.run(dirIntent);
  expect(io.open).toHaveBeenLastCalledWith(root, "com.todesktop.230313mzl4w4u92");

  // Remote session must never open a local directory
  view.remote = true;
  expect((await toolsWithMetrics.run(dirIntent)).message).toBeTruthy();
});

test("reveal and file open local workspace and outside-workspace paths while blocking remote or missing paths", async ({
  onTestFinished,
}) => {
  const { tools, root, view, io } = fixture(onTestFinished);
  view.remote = false;
  mkdirSync(join(root, "apps/desktop/dist/KotoMac.app/Contents"), { recursive: true });
  writeFileSync(join(root, "apps/desktop/dist/KotoMac-arm64.dmg"), "dmg");
  const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), "koto-outside-reveal-")));
  onTestFinished(() => rmSync(outsideDir, { recursive: true, force: true }));
  const outsideFile = join(outsideDir, "icons.html");
  writeFileSync(outsideFile, "<h1>icons</h1>");
  symlinkSync(outsideDir, join(root, "linked-outside"));

  const bundleReveal = {
    kind: "reveal" as const,
    targetKey: "k",
    sessionId: "s",
    scope: view.workbench.scope,
    path: "apps/desktop/dist/KotoMac.app",
  };
  expect(parseSystemIntent(bundleReveal)).toEqual(bundleReveal);
  expect(await tools.run(bundleReveal)).toEqual({});
  expect(io.reveal).toHaveBeenLastCalledWith(join(root, "apps/desktop/dist/KotoMac.app"));

  const fileReveal = {
    ...bundleReveal,
    path: "apps/desktop/dist/KotoMac-arm64.dmg",
  };
  expect(await tools.run(fileReveal)).toEqual({});
  expect(io.reveal).toHaveBeenLastCalledWith(join(root, "apps/desktop/dist/KotoMac-arm64.dmg"));
  expect(io.authorizeFile).not.toHaveBeenCalled();

  const outsideReveal = { ...bundleReveal, path: outsideFile };
  expect(parseSystemIntent(outsideReveal)).toEqual(outsideReveal);
  expect(await tools.run(outsideReveal)).toEqual({});
  expect(io.reveal).toHaveBeenLastCalledWith(outsideFile);

  const outsideDirReveal = { ...bundleReveal, path: outsideDir };
  expect(await tools.run(outsideDirReveal)).toEqual({});
  expect(io.reveal).toHaveBeenLastCalledWith(outsideDir);

  expect(await tools.run({ ...bundleReveal, path: "linked-outside" })).toEqual({});
  expect(io.reveal).toHaveBeenLastCalledWith(outsideDir);

  const outsideOpen = {
    kind: "file" as const,
    targetKey: "k",
    sessionId: "s",
    scope: view.workbench.scope,
    path: outsideFile,
    editor: "vscode" as const,
  };
  expect(await tools.run(outsideOpen)).toEqual({});
  expect(io.authorizeFile).toHaveBeenCalledWith(outsideOpen);
  expect(io.open).toHaveBeenLastCalledWith(outsideFile, "com.microsoft.VSCode");

  io.reveal.mockClear();
  io.open.mockClear();
  expect((await tools.run({ ...bundleReveal, path: "missing.app" })).message).toBeTruthy();
  expect(
    (await tools.run({ ...bundleReveal, path: join(outsideDir, "missing.html") })).message,
  ).toBeTruthy();
  view.remote = true;
  expect((await tools.run(bundleReveal)).message).toBeTruthy();
  expect((await tools.run(outsideReveal)).message).toBeTruthy();
  expect((await tools.run(outsideOpen)).message).toBeTruthy();
  expect(io.reveal).not.toHaveBeenCalled();
  expect(io.open).not.toHaveBeenCalled();
});

test("one-off web browser choices are installed, non-loopback and never change preferences", async ({
  onTestFinished,
}) => {
  const { tools, io } = fixture(onTestFinished);
  const web = {
    kind: "web",
    targetKey: "k",
    url: "https://example.org/",
    browserId: "com.browser.test",
  } as const;
  await tools.run(web);
  expect(io.open).toHaveBeenCalledWith(web.url, web.browserId);
  expect((await tools.run({ kind: "browsers" })).browserId).toBe("");
  await tools.run({ ...web, browserId: "com.apple.Terminal" });
  await tools.run({ ...web, url: "http://localhost/" });
  expect(io.open).toHaveBeenCalledTimes(1);
});
