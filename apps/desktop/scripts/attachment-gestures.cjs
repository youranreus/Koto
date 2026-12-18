// Stock Electron, real renderer and preload, in-memory IPC. No OS clipboard or Koto service.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

function runIsolated() {
  const profile = fs.realpathSync(
    fs.mkdtempSync(join(require("node:os").tmpdir(), "koto-gestures-")),
  );
  try {
    const { buildSync } = require("esbuild");
    buildSync({
      entryPoints: ["src/preload.ts"],
      bundle: true,
      platform: "node",
      external: ["electron"],
      outfile: join(profile, "preload.cjs"),
    });
    buildSync({
      entryPoints: ["src/legacy-app.tsx"],
      bundle: true,
      platform: "browser",
      outfile: join(profile, "app.js"),
    });
    fs.copyFileSync("src/index.html", join(profile, "index.html"));
    fs.writeFileSync(join(profile, "sample"), "copied");
    const env = { ...process.env, HOME: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = require("node:child_process").spawnSync(
      require("electron"),
      [__filename, profile],
      {
        env,
        stdio: "inherit",
        timeout: 25000,
        killSignal: "SIGKILL",
      },
    );
    if (result.error) throw result.error;
    assert.equal(result.status, 0);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

async function check({ app, BrowserWindow, ipcMain }) {
  const profile = process.argv[2];
  assert.equal(profile, process.env.HOME);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  app.dock?.hide();
  const target = { projectId: "p", targetKey: "m", sessionId: "s" };
  const requests = [];
  const view = {
    ...target,
    revision: 1,
    connected: true,
    mode: "remote",
    pending: false,
    detail: "ready",
    session: { title: "会话", cwd: "/repo" },
    projects: [{ id: "p", name: "项目", path: "/repo" }],
    harnesses: [],
    rows: [{ kind: "assistant", id: "a", seq: 1, text: "正文" }],
  };
  ipcMain.handle("desktop:system", (_event, intent) => {
    assert.equal(intent.kind, "menu");
    return {};
  });
  ipcMain.handle("desktop:local", (_event, intent) => {
    if (intent.kind !== "read") requests.push(intent);
    return view;
  });
  ipcMain.handle("koto:drop", (_event, intent, path) => {
    requests.push({ ...intent, path });
    return view;
  });
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    width: 1200,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(profile, "preload.cjs"),
    },
  });
  await window.loadFile(join(profile, "index.html"));
  const content = window.webContents;
  const evaluate = (source) => content.executeJavaScript(source);
  const button = 'document.querySelector("[data-paste-attachment]")';
  async function until(check) {
    for (let i = 0; i < 150; i++) {
      if (await check()) return;
      await delay(25);
    }
    throw Error("No expected gesture result");
  }
  await until(() => evaluate(`!!${button}`));
  assert.equal(
    await evaluate('document.querySelector("[data-kind=assistant]").textContent'),
    "正文",
  );
  // A synthetic click lacks a trusted gesture. Each genuine click allows only one IPC.
  await evaluate(`${button}.click()`);
  await until(() => evaluate(`!!document.querySelector("[role=alert]") && !${button}.disabled`));
  assert.deepEqual(requests, []);
  const point = await evaluate(`(()=>{
    document.addEventListener("click",()=>{
      window.second=window.koto.local({kind:"pasteAttachment",... ${JSON.stringify(target)}}).then(()=>true,()=>false);
    },{once:true});
    const rect=${button}.getBoundingClientRect();
    return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
  })()`);
  const driver = content.debugger;
  driver.attach("1.3");
  for (const type of ["mousePressed", "mouseReleased"])
    await driver.sendCommand("Input.dispatchMouseEvent", {
      type,
      ...point,
      button: "left",
      clickCount: 1,
    });
  await until(() => requests.length === 1);
  assert.equal(await evaluate("window.second"), false);
  assert.deepEqual(requests, [{ ...target, kind: "pasteAttachment" }]);
  const sample = join(profile, "sample");
  for (const files of [[sample], [sample, join(profile, "index.html")]]) {
    for (const type of ["dragEnter", "dragOver", "drop"])
      await driver.sendCommand("Input.dispatchDragEvent", {
        type,
        ...point,
        data: { items: [], files, dragOperationsMask: 1 },
      });
  }
  await until(() => requests.length >= 3);
  assert.deepEqual(requests.slice(1), [
    { ...target, kind: "attachFile", path: sample },
    { ...target, kind: "attachFile", path: "" },
  ]);
  // Native clicks grant only the action displayed at capture, once and on the current route.
  const stop = {
    kind: "panic",
    token: "scope",
    target: { scope: "machine", machineId: "A" },
    lock: true,
    confirmed: true,
  };
  const retry = { kind: "retry", id: "old", confirmUnknown: true };
  async function clickAction(kind, offered, requested, expected, targetKey = "m") {
    const before = requests.length;
    const pos = await evaluate(`(()=>{
      const button = document.createElement("button");
      button.style.cssText = "position:fixed;left:10px;top:100px;width:100px;height:40px;z-index:99999";
      button.dataset.collaborationTarget = "m";
      const key = "${kind}Action";
      if (${!!offered}) button.dataset[key] = JSON.stringify(${JSON.stringify(offered)});
      document.body.appendChild(button);
      window.outcome = undefined;
      button.onclick = () => {
        const intent = ${JSON.stringify({ kind, targetKey, action: requested })};
        button.dataset[key] = JSON.stringify(intent.action);
        const invoke = () => window.koto.local(intent).then(()=>true,()=>false);
        Promise.all([invoke(),invoke()]).then(result => {window.outcome=result; button.remove()});
      };
      const rect=button.getBoundingClientRect();
      return {x:Math.round(rect.x+rect.width/2), y:Math.round(rect.y+rect.height/2)};
    })()`);
    for (const type of ["mousePressed", "mouseReleased"])
      await driver.sendCommand("Input.dispatchMouseEvent", {
        type,
        ...pos,
        button: "left",
        clickCount: 1,
      });
    await until(() => evaluate("!!window.outcome"));
    assert.deepEqual(await evaluate("window.outcome"), [expected, false]);
    assert.equal(requests.length, before + Number(expected));
  }
  await clickAction("dispatch", undefined, stop, false);
  await clickAction("dispatch", stop, { ...stop, lock: false }, false);
  await clickAction("dispatch", stop, { ...stop, target: { scope: "global" } }, false);
  await clickAction(
    "dispatch",
    stop,
    { ...stop, target: { scope: "machine", machineId: "B" } },
    false,
  );
  await clickAction("dispatch", stop, stop, false, "other");
  await clickAction("dispatch", stop, stop, true);
  const approve = {
    kind: "approve",
    token: "scope",
    proposalId: "p",
    prompt: "A",
    runtimeMode: "auto",
  };
  await clickAction("dispatch", approve, { ...approve, prompt: "B" }, false);
  await clickAction("dispatch", approve, { ...approve, proposalId: "q" }, false);
  await clickAction("dispatch", approve, approve, true);
  await clickAction("assistant", retry, { ...retry, id: "other" }, false);
  await clickAction("assistant", retry, { ...retry, kind: "discard" }, false);
  await clickAction("assistant", retry, retry, true);
  console.log("Koto attachment gestures passed", process.versions.electron);
}
if (process.versions.electron) {
  const electron = require("electron");
  check(electron).then(
    () => electron.app.exit(0),
    (error) => {
      console.error(error);
      electron.app.exit(1);
    },
  );
} else runIsolated();
