// Test-only stock Electron host. Keep the real main, preload and renderer bundles intact.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, basename } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, clipboard, dialog, Menu, safeStorage } = require("electron");

const checkSetup = require("../../../tests/fixtures/setup-ui.cjs");

async function crashRenderer(content, response = "auto") {
  const owner = BrowserWindow.fromWebContents(content);
  const oldProcess = content.getOSProcessId();
  const oldMenu = Menu.getApplicationMenu();
  let warning;
  const original = dialog.showMessageBoxSync;
  dialog.showMessageBoxSync = (window, options) => {
    warning = { window, options };
    return response === "retry" ? 1 : options.cancelId;
  };
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Renderer recovery timed out")), 5000);
      function finish(outcome) {
        clearTimeout(timer);
        owner.off("closed", closed);
        content.off("did-finish-load", loaded);
        resolve(outcome);
      }
      const closed = () => finish("closed");
      const loaded = () => finish("loaded");
      owner.once("closed", closed);
      content.once("did-finish-load", loaded);
      content.forcefullyCrashRenderer();
    });
    if (response === "auto") assert.equal(warning, undefined);
    else {
      assert.equal(warning?.window, owner);
      assert.match(warning.options.detail, /诊断/);
      assert.equal(warning.options.defaultId, warning.options.cancelId);
    }
    if (response === "close") {
      assert.equal(result, "closed");
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      return;
    }
    assert.equal(result, "loaded");
    await checkSetup(content, false);
    assert.notEqual(content.getOSProcessId(), oldProcess);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    const menu = Menu.getApplicationMenu();
    assert.notEqual(menu, oldMenu);
    assert.ok(menu.items[0].submenu.items.some((item) => item.role === "quit"));
  } finally {
    dialog.showMessageBoxSync = original;
  }
}

const [, , home, mode] = process.argv;
const loseReceipt = process.argv.includes("--lose-receipt");
const crash = process.argv.includes("--crash");
assert.match(basename(home), /^koto-local-ui-[a-zA-Z0-9]{6}$/);
assert.equal(fs.realpathSync(home), home);
assert.equal(home, process.env.HOME);
assert.equal(fs.statSync(home).uid, process.getuid());
assert.equal(fs.statSync(home).mode & 0o077, 0);
assert.ok(["first", "reopen"].includes(mode));
const user = os.userInfo();
assert.notEqual(home, user.homedir);
os.userInfo = () => ({ ...user, homedir: home });
assert.equal(require("node:os").userInfo().homedir, home);
app.setPath("appData", home);
app.setPath("sessionData", home);
app.commandLine.appendSwitch("use-mock-keychain");
app.dock?.hide();
function unexpectedClipboard() {
  throw Error("unexpected clipboard access");
}
Object.assign(clipboard, {
  read: unexpectedClipboard,
  readText: unexpectedClipboard,
  writeText: unexpectedClipboard,
});
safeStorage.isEncryptionAvailable = () => false;
safeStorage.encryptString = safeStorage.decryptString = () => {
  throw Error("unexpected keychain access");
};

// Keep the lost receipt pending through cold start. The saved mode now reconnects
// automatically, so withhold only the temporary Machine's discovery data.
const descriptor = join(home, ".koto/userdata/daemon.json");
if (loseReceipt && mode === "reopen") {
  fs.renameSync(descriptor, `${descriptor}.offline`);
  fs.writeFileSync(descriptor, "{}", { flag: "wx", mode: 0o600 });
}

async function waitForMarker(name) {
  const until = Date.now() + 6000;
  while (!fs.existsSync(join(home, name))) {
    assert.ok(Date.now() < until, `Timed out waiting for ${name}`);
    await delay(25);
  }
}

const measure = process.argv.includes("--measure");
async function check(content, loaded) {
  assert.equal(app.getPath("userData"), join(home, "Koto Desktop"));
  const js = (source) => content.executeJavaScript(source);
  async function waitFor(name, condition, expectedAlert) {
    const deadline = Date.now() + 6000;
    do {
      if (await js(condition)) return;
      const error = await js('document.querySelector("[role=alert]")?.textContent');
      if (error && error !== expectedAlert) throw Error(`${name}: ${error}`);
      await delay(25);
    } while (Date.now() < deadline);
    throw Error(`Timed out: ${name}`);
  }
  async function click(text) {
    await waitFor(
      text,
      `(() => {
   const element=Array.from(document.querySelectorAll("button:enabled")).find(b=>b.textContent.trim()===${JSON.stringify(text)});
   if (!element)return false;
   element.click();
   return true;
  })()`,
    );
  }
  await checkSetup(content, mode === "first");
  if (mode === "first") {
    await click("稍后设置");
    await click("继续设置");
    await click("连接本机");
    await click("project");
    const view = await js('window.koto.local({kind:"read"})');
    assert.equal(view.mode, "embedded");
    assert.ok(view.connected && !view.remote && !view.takeoverAvailable);
    await click("Codex");
    await click("Test model");
    await js(`(()=>{
   const field=document.querySelector("[data-lexical-editor]");
   field.focus();
  })()`);
    await content.insertText("edit this project");
    if (crash) {
      await waitFor(
        "saved draft",
        'window.koto.local({kind:"read"}).then(v=>v.composer?.prompt==="edit this project" && v.composer.model==="fixture")',
      );
      await crashRenderer(content);
      await waitFor(
        "restored draft",
        'document.querySelector("[data-lexical-editor]")?.textContent==="edit this project"',
      );
    }
    await click("发送");
    if (loseReceipt) {
      await waitFor(
        "pending submission",
        'window.koto.local({kind:"read"}).then(v=>v.connected && v.pending)',
      );
      await waitForMarker("accepted");
      fs.writeFileSync(join(home, mode), "", { flag: "wx" });
      console.log("Closing client before session.create returns");
      return;
    }
    if (crash) {
      const pending = 'window.koto.local({kind:"read"}).then(v=>v.connected && v.pending)';
      await waitFor("pending submission", pending);
      await crashRenderer(content, "retry");
      await waitFor("restored pending submission", pending);
      fs.writeFileSync(join(home, "pending"), "");
    }
    await waitFor(
      "created",
      'document.querySelector("[data-kind=user]")?.textContent==="edit this project" && !document.querySelector("[role=status]")',
    );
    fs.writeFileSync(join(home, "sent"), "");
    if (process.argv[4] === "--runtime") {
      await require("./runtime-ui.cjs")({
        mode: process.argv[5],
        js,
        click,
        waitFor,
        visible: () => fs.writeFileSync(join(home, "visible"), ""),
      });
      fs.writeFileSync(join(home, mode), "", { flag: "wx" });
      return;
    }
    await waitFor(
      "stream",
      'document.querySelector("[data-kind=assistant]")?.textContent==="writing" && document.querySelector("[data-kind=step]")?.textContent.includes("write file")',
    );
    if (crash) {
      await crashRenderer(content, "retry");
      await waitFor(
        "restored stream",
        'document.querySelector("[data-kind=assistant]")?.textContent==="writing" && document.querySelector("[data-kind=step]")?.textContent.includes("write file")',
      );
      assert.equal((await js('window.koto.local({kind:"read"})')).connected, true);
    }
    fs.writeFileSync(join(home, "streamed"), "");
    await waitFor(
      "reply after tool",
      'document.querySelectorAll("[data-kind=assistant]").length===2',
    );
    assert.deepEqual(
      await js(
        'Array.from(document.querySelectorAll("[data-kind]"),p=>[p.dataset.kind,p.textContent])',
      ),
      [
        ["user", "edit this project"],
        ["assistant", "writing"],
        ["step", "已完成 · write file"],
        ["assistant", " done"],
      ],
    );
    fs.writeFileSync(join(home, "segmented"), "");
  } else {
    let discoveryError;
    if (loseReceipt) {
      const offline = await js('window.koto.local({kind:"read"})');
      assert.ok(!offline.connected && offline.pending);
      discoveryError = offline.error;
      assert.match(discoveryError, /后台服务归属/);
      fs.renameSync(`${descriptor}.offline`, descriptor);
    }
    await waitFor(
      "automatic reconnect on reopen",
      'window.koto.local({kind:"read"}).then(v=>v.connected && v.detail==="ready")',
      discoveryError,
    );
  }
  await waitFor(
    "reply",
    'document.querySelector("[data-kind=assistant]")?.textContent==="writing done"',
  );
  if (loseReceipt) assert.equal((await js('window.koto.local({kind:"read"})')).pending, false);
  assert.equal(await js('document.querySelector("bdi").textContent'), join(home, "project"));
  assert.deepEqual(
    await js(
      'Array.from(document.querySelectorAll("[data-kind]"),p=>[p.dataset.kind,p.textContent])',
    ),
    [
      ["user", "edit this project"],
      ["step", "已完成 · write file"],
      ["assistant", "writing done"],
    ],
  );
  if (process.argv.includes("--outage") && mode === "first") {
    fs.writeFileSync(join(home, "ready-for-outage"), "", { flag: "wx" });
    await waitFor("Machine disconnect", 'window.koto.local({kind:"read"}).then(v=>!v.connected)');
    assert.equal(
      await js('document.querySelector("[data-kind=assistant]")?.textContent'),
      "writing done",
    );
    await waitForMarker("restarted");
    await click("重新连接");
    await waitFor(
      "same Machine reconnect",
      'window.koto.local({kind:"read"}).then(v=>v.connected && v.detail==="ready")',
    );
    assert.deepEqual(
      await js('Array.from(document.querySelectorAll("[data-kind=user]"),p=>p.textContent)'),
      ["edit this project"],
    );
    console.log("Client remained open across Machine restart");
  }
  if (crash && mode === "first") await crashRenderer(content, "close");
  if (measure) {
    fs.writeFileSync(join(home, "loaded"), String(loaded), { flag: "wx" });
    fs.renameSync(join(home, "loaded"), join(home, mode));
    await waitForMarker(`${mode}-sampled`);
  } else fs.writeFileSync(join(home, mode), "", { flag: "wx" });
  console.log("Local desktop UI verified:", mode);
}

app.once("browser-window-created", (_event, window) => {
  window.webContents.once("did-finish-load", () => {
    check(window.webContents, process.hrtime.bigint()).then(
      () => app.exit(0),
      (error) => {
        console.error(error);
        app.exit(1);
      },
    );
  });
});
require(
  join(home, measure || process.argv.includes("--signed") ? "app.asar/main.cjs" : "app/main.cjs"),
);
