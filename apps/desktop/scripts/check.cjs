// Runs under stock Electron. Never packaged, never starts an installed Koto instance.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { app, BrowserWindow, ipcMain, Menu } = require("electron");

app.setPath("appData", process.argv[2]);
app.setPath("sessionData", process.argv[2]);
app.dock?.hide();
const timer = setTimeout(() => {
  console.error("Electron smoke timed out");
  app.exit(1);
}, 30000);

async function checkStatusRefresh(content) {
  // Replay only after testing real IPC. No fixture or override ships in the ASAR.
  const readings = [
    { service: "requiresApproval", disk: "denied", browserCount: 2 },
    { service: "enabled", disk: "granted", browserCount: 2 },
  ];
  ipcMain.removeHandler("desktop:status");
  let calls = 0;
  ipcMain.handle("desktop:status", () => {
    const reading = readings[calls++];
    assert.ok(reading, "Unexpected status request");
    return reading;
  });
  for (const expectedDisk of ["未授权", "已授权"]) {
    const text = await content.executeJavaScript(`(async()=>{
    const dialog = document.querySelector('[role="dialog"]');
    const button = Array.from(dialog?.querySelectorAll("button") ?? []).find(b => b.textContent === "重新检查");
    if (!button) return null;
    const readStatus = (pane) => dialog.querySelector('[data-permission-pane="' + pane + '"] [data-permission-status]')?.textContent?.trim() ?? "";
    const done = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (!button.disabled && readStatus("disk") === "${expectedDisk}") {
          observer.disconnect();
          resolve(readStatus("disk"));
        }
      });
      observer.observe(dialog, { attributes: true, subtree: true, childList: true, characterData: true });
    });
    button.click();
    return done;
  })()`);
    assert.deepEqual(text, expectedDisk);
  }
  assert.equal(calls, readings.length);
}

// Exercise the packaged mode switch and its IPC binding using only the empty test profile.
async function checkRemoteMode(content) {
  const result = await content.executeJavaScript(`(async()=>{
    const previous = await window.koto.local({kind:"read"});
    const dialog = document.querySelector('[role="dialog"]');
    const trigger = dialog?.querySelector('[role="combobox"][aria-label="运行方式"]');
    if (trigger && !trigger.disabled) {
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      trigger.click();
      let remoteOpt = null;
      for (let i = 0; i < 20 && !remoteOpt; i++) {
        await new Promise(resolve => setTimeout(resolve, 30));
        remoteOpt = Array.from(document.querySelectorAll('[role="option"]')).find(
          (el) => el.textContent?.trim() === "仅远程",
        );
      }
      if (!remoteOpt) return null;
      remoteOpt.click();
    } else {
      const remote = dialog?.querySelector('[role="radio"][value="remote"]');
      if (!remote || remote.disabled) return null;
      remote.click();
    }
    await new Promise(resolve => setTimeout(resolve, 50));
    const save = Array.from(dialog.querySelectorAll("button")).find(b => b.textContent === "保存方式");
    if (!save || save.disabled) return null;
    save.click();
    let next = await window.koto.local({kind:"read"});
    for (let i = 0; i < 40 && next.mode !== "remote"; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      next = await window.koto.local({kind:"read"});
    }
    const cancel = Array.from(dialog.querySelectorAll("button")).find(
      b => b.textContent === "取消" || b.getAttribute("aria-label") === "关闭",
    );
    cancel?.click();
    await new Promise(resolve => setTimeout(resolve, 80));
    return [
      next.mode,
      next.hubStatus,
      next.targetKey !== previous.targetKey,
      await window.koto.local({kind:"refresh",targetKey:previous.targetKey}).then(()=>false,()=>true),
      Boolean(document.querySelector(".desktop[data-connected]")),
      document.body.innerText.includes("尚未连接本机后台服务")
    ];
  })()`);
  assert.deepEqual(result, ["remote", "unpaired", true, true, true, false]);
}

async function checkWindowLifecycle(window) {
  const menu = Menu.getApplicationMenu();
  assert.equal(menu.getMenuItemById("info").enabled, false);
  assert.equal(menu.getMenuItemById("refresh").enabled, false);
  assert.equal(menu.getMenuItemById("terminal").enabled, false);

  const closed = once(window, "closed");
  window.close();
  await closed;
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  const created = once(app, "browser-window-created");
  app.emit("activate");
  const [, reopened] = await created;
  assert.notEqual(reopened.id, window.id);
  await once(reopened.webContents, "did-finish-load");
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.equal(
    (await reopened.webContents.executeJavaScript('window.koto.local({kind:"read"})')).mode,
    "remote",
  );
  console.log("Menu state, cancelled quit, close and reactivate passed");
}

app.once("browser-window-created", (_event, window) => {
  if (process.argv.includes("--koto-test-sandbox")) return;
  const content = window.webContents;
  content.once("did-finish-load", async () => {
    try {
      const preferences = content.getLastWebPreferences();
      assert.equal(preferences.sandbox, true);
      assert.equal(preferences.contextIsolation, true);
      assert.equal(preferences.nodeIntegration, false);
      const result = await content.executeJavaScript(`(async()=>{
        const blocked = async (url, expected) => {
          const violation = new Promise(resolve => {
            const listener = event => {
              if (!event.isTrusted || event.effectiveDirective !== "connect-src" ||
                  event.blockedURI !== expected || event.disposition !== "enforce") return;
              document.removeEventListener("securitypolicyviolation", listener);
              resolve(true);
            };
            document.addEventListener("securitypolicyviolation", listener);
          });
          const failed = await fetch(url).then(() => false, () => true);
          return failed && await violation;
        };
        const status=await window.koto.readStatus();
        if(!document.querySelector(".desktop[data-connected]")){
          await new Promise(resolve=>{
            const observer=new MutationObserver(()=>{
              if(document.querySelector(".desktop[data-connected]")){observer.disconnect();resolve()}
            });
            observer.observe(document.body,{subtree:true,childList:true});
          });
        }
        return {
          api:Object.keys(window.koto).sort(),
          sideDenied:await window.koto.side({}).then(()=>false,()=>true),
          childDenied:await window.koto.subagents({}).then(()=>false,()=>true),
          gitDenied:await window.koto.diff({kind:"file",action:"stage",path:"test",reviewId:"test",targetKey:"test",scope:"0".repeat(64),sessionId:"test"}).then(()=>false,()=>true),
          fileDenied:await window.koto.files({kind:"read",readId:"test",targetKey:"test",scope:"0".repeat(64),sessionId:"test",path:"../private"}).then(()=>false,()=>true),
          unknownTargetUsage:await window.koto.subscriptionUsage({targetKey:"test",sessionId:"test",force:false}),
          completionDenied:await window.koto.complete({kind:"file",targetKey:"test",projectId:"test",query:"",cwd:"/"}).then(()=>false,()=>true),
          localDenied:await window.koto.local({kind:"pick",path:"/etc"}).then(()=>false,()=>true),
          illegal:await window.koto.readStatus({path:"credentials"}).then(()=>false,()=>true),
          keys:Object.keys(status).sort(),
          node:typeof process !== "undefined" || typeof require !== "undefined",
          file:await blocked("file:///etc/hosts", "file"),
          network:await blocked("https://example.invalid", "https://example.invalid/"),
          popup:window.open("about:blank")===null,
          evalBlocked:(()=>{try{eval("1");return false}catch{return true}})()
        };
      })()`);
      assert.deepEqual(result, {
        api: [
          "complete",
          "copy",
          "diff",
          "files",
          "listen",
          "listenSide",
          "local",
          "onSystem",
          "onTerminal",
          "onUpdates",
          "projects",
          "readStatus",
          "settings",
          "side",
          "subagents",
          "subscriptionUsage",
          "system",
          "terminal",
        ],
        completionDenied: true,
        unknownTargetUsage: { status: "failed", windows: [] },
        sideDenied: true,
        childDenied: true,
        gitDenied: true,
        fileDenied: true,
        illegal: true,
        localDenied: true,
        keys: ["browserCount", "disk", "service"],
        node: false,
        file: true,
        network: true,
        popup: true,
        evalBlocked: true,
      });
      assert.equal(
        await content.executeJavaScript(
          'Boolean(document.querySelector(".desktop[data-connected]")) && !window.kotoDevRuntime && !window.kotoDevMock',
        ),
        true,
      );
      await content.executeJavaScript(`(async()=>{
        const waitFor = (fn) => new Promise(resolve => {
          if (fn()) return resolve();
          const observer = new MutationObserver(() => {
            if (fn()) { observer.disconnect(); resolve(); }
          });
          observer.observe(document.body, { subtree: true, childList: true, attributes: true });
        });
        await waitFor(() => Boolean(document.querySelector('[role="dialog"]')));
        const skip = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
          b => b.textContent === "跳过" || b.textContent === "暂不配置，直接进入工作台",
        );
        if (!skip) throw Error("Missing first-run setup");
        skip.click();
        await waitFor(() => !document.querySelector('[role="dialog"]') && document.body.style.pointerEvents !== "none");
      })()`);
      const settings = Menu.getApplicationMenu().getMenuItemById("settings");
      for (let i = 0; i < 50 && !settings.enabled; i++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(settings.enabled);
      settings.click();
      await content.executeJavaScript(`(async()=>{
        const waitFor = async (fn) => {
          for(let i=0; i<100; i++) {
            if(fn()) return;
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          throw Error("Missing system settings");
        };
        await waitFor(() => document.getElementById("settings-高级"));
        document.getElementById("settings-高级").click();
        await waitFor(() =>
          Array.from(document.querySelectorAll('[role="dialog"] button')).some(
            b => b.textContent === "重新检查" && !b.disabled,
          )
        );
      })()`);
      await checkStatusRefresh(content);
      await content.executeJavaScript(`(async()=>{
        document.getElementById("settings-常规").click();
        for (let i = 0; i < 100; i++) {
          if (document.querySelector('[data-setting-id="general-mode"]')) return;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error("Missing mode settings");
      })()`);
      await checkRemoteMode(content);
      const notified = once(app, "second-instance");
      const second = spawn(process.execPath, process.argv.slice(1), { stdio: "inherit" });
      const [[code]] = await Promise.all([once(second, "exit"), notified]);
      assert.equal(code, 0);
      assert.deepEqual(
        BrowserWindow.getAllWindows().map((w) => w.id),
        [window.id],
      );
      await checkWindowLifecycle(window);
      console.log("Desktop smoke passed", result);
      clearTimeout(timer);
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
if (process.argv[3] === "--packaged") {
  require("../dist/KotoMac.app/Contents/Resources/app.asar/main.cjs");
} else {
  require("../dist/app/main.cjs");
}
