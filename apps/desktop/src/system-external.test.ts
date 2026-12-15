import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
    open: vi.fn(async (_target: string, _bundle?: string) => {}),
    browsers: vi.fn(() => ["com.browser.test"]),
    reveal: vi.fn(),
    confirm: vi.fn(() => true),
    automate: vi.fn(async (_command: string) => {}),
    copy: vi.fn(),
    terminal: vi.fn(async () => {}),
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
test("terminal automation is confirmed, with an explicit copy fallback on denial", async ({
  onTestFinished,
}) => {
  const { tools, io } = fixture(onTestFinished);
  const login = parseSystemIntent({ kind: "terminal", action: "login", harness: "codex" });
  io.confirm.mockReturnValueOnce(false);
  await tools.run(login);
  expect(io.automate).not.toHaveBeenCalled();
  io.automate.mockRejectedValueOnce(Error());
  await tools.run(login);
  expect(io.automate).toHaveBeenCalledWith("codex login");
  expect(io.copy).toHaveBeenCalledWith("codex login");
  expect(io.terminal).toHaveBeenCalledOnce();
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
