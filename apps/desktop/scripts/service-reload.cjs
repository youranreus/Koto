// From apps/desktop run node scripts/service-reload.cjs with stock Electron.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

if (!process.versions.electron) {
  const profile = fs.realpathSync(
    fs.mkdtempSync(join(require("node:os").tmpdir(), "koto-reload-")),
  );
  try {
    const outfile = join(profile, "main.cjs");
    require("esbuild").buildSync({
      entryPoints: [__filename],
      bundle: true,
      platform: "node",
      external: ["electron", "esbuild"],
      outfile,
    });
    const env = { ...process.env, HOME: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = require("node:child_process").spawnSync(
      process.env.ELECTRON_BIN || require("electron"),
      [outfile],
      { env, stdio: "inherit", timeout: 25000 },
    );
    if (child.error) throw child.error;
    assert.equal(child.status, 0);
  } finally {
    fs.rmSync(profile, { force: true, recursive: true });
  }
} else {
  const { app, BrowserWindow } = require("electron");
  app.setPath("userData", __dirname);
  app.setPath("sessionData", __dirname);
  app.dock?.hide();
  app
    .whenReady()
    .then(() => check(new BrowserWindow({ show: false })))
    .then(
      () => app.exit(0),
      (e) => {
        console.error(e);
        app.exit(1);
      },
    );
}

async function check(owner) {
  const { ServiceBrowser } = require("../src/dev-browser.ts");
  const { ServiceStreams } = require("../../machine/src/dev-service.ts");
  const streams = new ServiceStreams();
  const browser = new ServiceBrowser();
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  let visits = 0;
  const server = require("node:http")
    .createServer(async (req, res) => {
      if (req.url !== "/app?q=1") return res.writeHead(404).end();
      const visit = ++visits;
      if (visit === 1) {
        first.resolve();
        await release.promise;
      }
      res.writeHead(200, { "Content-Type": "text/html" }).end("<title>" + visit + "</title>");
    })
    .listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/app?q=1";
  const workspace = {
    devService: () => ({
      current() {},
      send: (cmd) => streams.request(owner, { machineId: "m", sessionId: "s", url, ...cmd }),
    }),
  };
  const act = (kind) => browser.act(owner, workspace, { id: "tab", kind, url, target: {} });
  try {
    await act("open");
    const web = owner.contentView.children[0].webContents;
    // Cancel before the redirect, then cancel again after the proxy has
    // consumed its ticket but before the service returns any response.
    await act("reload");
    await first.promise;
    await act("reload");
    const ready = async (expected) => {
      for (let i = 0; i < 200; i++) {
        const state = await act("status");
        assert.equal(state.failed, false, JSON.stringify(state));
        if (!state.loading && web.getTitle() === String(expected)) return;
        await delay(25);
      }
      assert.fail("Expected visit " + expected + " got " + web.getTitle());
    };
    await ready(2);
    release.resolve();
    await act("reload");
    await ready(3);
    await new Promise((resolve) => server.close(resolve));
    await act("reload");
    for (let i = 0; i < 200; i++) {
      if ((await act("status")).failed) return;
      await delay(25);
    }
    assert.fail("Disconnect was not reported");
  } finally {
    release.resolve();
    browser.clear();
    streams.disconnect(owner);
    if (server.listening) server.close();
  }
}
