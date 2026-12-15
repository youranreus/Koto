// Runs under stock Electron. Never packaged, never starts an installed Koto instance.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { app, BrowserWindow, dialog, ipcMain, Menu } = require("electron");

app.setPath("appData", process.argv[2]);
app.setPath("sessionData", process.argv[2]);
app.dock?.hide();
const timer = setTimeout(() => {
  console.error("Electron smoke timed out");
  app.exit(1);
}, 30000);

async function checkStatusRefresh(content) {
  // Replay only after testing real IPC. No fixture or override ships in the ASAR.
  const readings = ["requiresApproval", "enabled"];
  ipcMain.removeHandler("desktop:status");
  let calls = 0;
  ipcMain.handle("desktop:status", () => {
    const service = readings[calls++];
    assert.ok(service, "Unexpected status request");
    return { service, automation: "unknown", disk: "granted", browserCount: 2 };
  });
  for (const service of ["等待批准", "已启用"]) {
    const displayed = await content.executeJavaScript(`(async()=>{
    const button = document.querySelector("button[data-check-service]");
    if (!button || button.textContent !== "重新检查") return null;
    const done = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (!button.disabled) {
          observer.disconnect();
          resolve(Array.from(document.querySelectorAll("dd"), item => item.textContent));
        }
      });
      observer.observe(button, { attributes: true, attributeFilter: ["disabled"] });
    });
    button.click();
    return done;
  })()`);
    assert.deepEqual(displayed, [service, "已允许", "未确定", "已找到 2 个"]);
  }
  assert.equal(calls, readings.length);
}

// Exercise the packaged mode switch and its IPC binding using only the empty test profile.
async function checkRemoteMode(content) {
  const result = await content.executeJavaScript(`(async()=>{
    const previous = await window.koto.local({kind:"read"});
    const remote = document.querySelector('[role="radio"][value="remote"]');
    if (!remote || remote.disabled) return null;
    const changed = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[role="radio"][value="remote"][aria-checked="true"]')) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(document.body, { attributes:true, subtree:true, childList:true });
    });
    remote.click();
    await changed;
    const next = await window.koto.local({kind:"read"});
    return [
      next.mode,
      next.hubStatus,
      next.targetKey !== previous.targetKey,
      await window.koto.local({kind:"refresh",targetKey:previous.targetKey}).then(()=>false,()=>true),
      document.querySelectorAll("dd").length,
      document.body.innerText.includes("粘贴配对链接"),
      document.body.innerText.includes("连接本机")
    ];
  })()`);
  assert.deepEqual(result, ["remote", "unpaired", true, true, 0, true, false]);
}

async function checkWindowLifecycle(window) {
  const menu = Menu.getApplicationMenu();
  assert.equal(menu.getMenuItemById("info").enabled, false);
  assert.equal(menu.getMenuItemById("refresh").enabled, false);
  assert.equal(menu.getMenuItemById("terminal").enabled, false);
  const ask = dialog.showMessageBoxSync;
  let cancelled = false;
  try {
    dialog.showMessageBoxSync = (owner, options) => {
      assert.equal(owner, window);
      assert.equal(options.buttons[options.cancelId], "取消");
      cancelled = true;
      return options.cancelId;
    };
    app.quit();
    assert.equal(cancelled, true);
    assert.equal(window.isDestroyed(), false);
  } finally {
    dialog.showMessageBoxSync = ask;
  }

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
        if(document.querySelectorAll("dd").length!==4){
          await new Promise(resolve=>{
            const observer=new MutationObserver(()=>{
              if(document.querySelectorAll("dd").length===4){observer.disconnect();resolve()}
            });
            observer.observe(document.body,{subtree:true,childList:true});
          });
        }
        return {
          api:Object.keys(window.koto).sort(),
          gitDenied:await window.koto.diff({kind:"file",action:"stage",path:"test",reviewId:"test",targetKey:"test",scope:"0".repeat(64),sessionId:"test"}).then(()=>false,()=>true),
          fileDenied:await window.koto.files({kind:"read",readId:"test",targetKey:"test",scope:"0".repeat(64),sessionId:"test",path:"../private"}).then(()=>false,()=>true),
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
          "diff",
          "files",
          "listen",
          "local",
          "onSystem",
          "onTerminal",
          "projects",
          "readStatus",
          "settings",
          "system",
          "terminal",
        ],
        completionDenied: true,
        gitDenied: true,
        fileDenied: true,
        illegal: true,
        localDenied: true,
        keys: ["automation", "browserCount", "disk", "service"],
        node: false,
        file: true,
        network: true,
        popup: true,
        evalBlocked: true,
      });
      assert.equal(await content.executeJavaScript("document.querySelectorAll('dd').length"), 4);
      assert.deepEqual(
        await content.executeJavaScript(`[
        document.querySelector("dt").textContent,
        getComputedStyle(document.querySelector("dd:last-child")).fontVariantNumeric
      ]`),
        ["本机后台服务", "tabular-nums"],
      );
      await checkStatusRefresh(content);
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
