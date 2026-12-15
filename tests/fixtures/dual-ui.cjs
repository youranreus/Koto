// Test host only. Never load the installed application or use the real account's clipboard/keychain.
const assert = require("node:assert/strict");
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const { basename, join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, clipboard, dialog, safeStorage } = require("electron");
const checkSetup = require("./setup-ui.cjs");
const [, , home, phase] = process.argv;
assert.match(basename(home), /^koto-dual-[a-zA-Z0-9]{6}$/);
assert.equal(fs.realpathSync(home), home);
assert.equal(process.env.HOME, home);
assert.equal(fs.statSync(home).mode & 0o077, 0);
const user = os.userInfo();
assert.equal(fs.statSync(home).uid, user.uid);
assert.notEqual(home, user.homedir);
os.userInfo = () => ({ ...user, homedir: home });
app.setPath("appData", home);
app.setPath("sessionData", home);
app.commandLine.appendSwitch("use-mock-keychain");
app.dock?.hide();
const { link, direct, other } = JSON.parse(fs.readFileSync(join(home, "scenario.json"), "utf8"));
const key = phase === "locked" ? randomBytes(32) : fs.readFileSync(join(home, "key"));
let credential;

Object.assign(safeStorage, {
  isEncryptionAvailable: () => true,
  encryptString(value) {
    credential = JSON.parse(value).credential;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
  },
  decryptString(value) {
    const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
    cipher.setAuthTag(value.subarray(-16));
    return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString();
  },
});
clipboard.writeText = clipboard.read = () => {
  throw Error("unexpected clipboard access");
};
dialog.showOpenDialog = async (_owner, options) => {
  assert.equal(phase, "locked");
  assert.equal(options.title, "选择附件");
  return { canceled: false, filePaths: [join(home, "offline.txt")] };
};
clipboard.readText = () => {
  assert.equal(phase, "pair");
  return link;
};
dialog.showMessageBoxSync = (_owner, options) => {
  assert.equal(phase, "pair");
  assert.equal(options.buttons[1], "配对");
  assert.ok(options.detail.includes("https://127.0.0.1:"));
  return 1;
};
async function check(content) {
  assert.equal(app.getPath("userData"), join(home, "Koto Desktop"));
  const js = (source) => content.executeJavaScript(source);
  const read = () => js('window.koto.local({kind:"read"})');
  async function until(name, test) {
    const end = Date.now() + 12000;
    do {
      if (await test()) return;
      await delay(30);
    } while (Date.now() < end);
    const view = await read();
    throw Error(
      `Timeout ${name}, mode=${view.mode} hub=${view.hubStatus} connected=${view.connected} machines=${view.machines.length}`,
    );
  }
  async function click(text) {
    await until(text, () =>
      js(`(()=>{
      const button=[...document.querySelectorAll("button:enabled")].find(b=>b.textContent.trim()===${JSON.stringify(text)});
      if(!button)return false;
      button.click();return true;
    })()`),
    );
  }
  async function switchTo(machineId, connected = true) {
    const view = await read();
    if (view.machineId !== machineId) {
      await until("switch", () =>
        js(`(()=>{
        const button=[...document.querySelectorAll('[aria-label="设备"] button:enabled')].find(b=>b.value===${JSON.stringify(machineId)});
        if(!button)return false;
        button.click();return true;
      })()`),
      );
    }
    await until("target", async () => {
      const view = await read();
      return view.machineId === machineId && view.connected === connected;
    });
  }
  async function realClick(label) {
    let point;
    await until(label, async () => {
      point = await js(`(()=>{
 const button=[...document.querySelectorAll('button:enabled')].find(b=>(b.getAttribute("aria-label")===${JSON.stringify(label)}||b.innerText===${JSON.stringify(label)})&&b.offsetWidth);
 if(!button)return;
 button.scrollIntoView({block:'center'});
 const {x,y,width,height}=button.getBoundingClientRect();
 return {x:Math.floor(x+width/2),y:Math.floor(y+height/2)};
 })()`);
      return !!point;
    });
    for (const type of ["mouseMove", "mouseDown", "mouseUp"])
      content.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
  }
  async function terminals() {
    const view = await read();
    const target = {
      targetKey: view.targetKey,
      scope: view.workbench.scope,
      sessionId: view.sessionId,
    };
    await assert.rejects(
      js(`window.koto.terminal(${JSON.stringify({ ...target, kind: "open" })})`),
    );
    const menu = require("electron").Menu.getApplicationMenu().getMenuItemById("terminal");
    await until("terminal command enabled", () => menu.enabled);
    assert.equal(menu.accelerator, "Command+J");
    menu.click();
    await until(
      "first terminal",
      async () => (await read()).terminals?.items[0]?.status === "live",
    );
    await realClick("新建终端");
    await until(
      "second terminal",
      async () => (await read()).terminals?.items[1]?.status === "live",
    );
    const pids = (await read()).terminals.items.map((item) => item.pid);
    assert.equal(new Set(pids).size, 2);
    await realClick("移至右侧");
    await until("right dock", async () => (await read()).terminals?.dock === "right");
    await until("terminal size", async () => (await read()).terminals?.items[1].cols !== 80);
    await realClick("终端 1");
    await until("first active", async () => {
      const panel = (await read()).terminals;
      return panel.activeId === panel.items[0].id;
    });
    await until("focus", () =>
      js('document.activeElement.classList.contains("xterm-helper-textarea")'),
    );
    await content.insertText("echo KOTO_$((20+93)); pwd");
    content.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    content.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    await until("real terminal output", () => js('document.body.innerText.includes("KOTO_113")'));
    await realClick("运行操作");
    await realClick("运行 检查目录");
    await until(
      "one-shot expired",
      async () => (await read()).terminals?.items[2]?.status === "expired",
    );
    const cwd = join(home, "direct", "project");
    assert.equal(fs.readFileSync(join(cwd, "probe-result"), "utf8"), `${cwd}\n`);
    await until("run output", () => js('document.body.innerText.includes("PROBE_OK")'));
    await realClick("关闭终端");
    await until("removed expired", async () => (await read()).terminals?.items.length === 2);
    menu.click();
    await until("collapsed", async () => (await read()).terminals.collapsed);
    // A resize observed while visible may arrive after the menu has collapsed the drawer.
    const before = (await read()).terminals;
    const staleResize = { ...target, kind: "resize", id: before.activeId, cols: 73, rows: 20 };
    await js(`window.koto.terminal(${JSON.stringify(staleResize)})`);
    assert.deepEqual((await read()).terminals, before);
    console.warn("Checking two deliberate resize denials for foreign session and unknown tab");
    for (const wrong of [{ sessionId: "other" }, { id: "other" }]) {
      await assert.rejects(
        js(`window.koto.terminal(${JSON.stringify({ ...staleResize, ...wrong })})`),
      );
    }
    assert.deepEqual(
      (await read()).terminals.items.map((item) => item.pid),
      pids,
    );
    fs.writeFileSync(join(home, "pids"), JSON.stringify(pids));
  }
  async function edit(text) {
    await until("type", () =>
      js(`(()=>{
      const field=document.querySelector("[data-lexical-editor][contenteditable=true]");
      if(!field)return false;
      field.focus();document.getSelection().selectAllChildren(field);
      return true;
    })()`),
    );
    await content.insertText(text);
    await until("saved", async () => (await read()).composer?.prompt === text);
  }
  async function send(label, text, first = false) {
    if (first) {
      await click("project");
      await click("Codex");
      assert.equal(
        await js('document.querySelector("bdi").textContent'),
        join(home, label, "project"),
      );
      await edit(text);
    }
    await click("发送");
    if (text === "upload offline attachment") {
      await until("attachment needs reconciliation", async () => {
        const view = await read();
        return view.pending && view.hubStatus === "offline" && !view.connected;
      });
      await signal("reconcileAttachment");
      await until("attachment connection restored", async () => (await read()).connected);
    }
    if (text === "request permission") {
      await until("remote permission", () =>
        js(`!!document.querySelector('section[aria-label="权限请求"] button:enabled')`),
      );
      await js(`(()=>{
        const button=[...document.querySelectorAll('section[aria-label="权限请求"] button:enabled')].find(b=>b.textContent.trim()==="拒绝");
        button.click();
      })()`);
      await signal("approve");
      await until("lost race notice", () =>
        js('document.body.innerText.includes("权限请求已在另一台设备处理。")'),
      );
      await until("peer resolution", async () => {
        const view = await read();
        return (
          !view.requests.length &&
          view.rows.filter((row) => row.kind === "step" && row.text === "权限请求 · 允许本次")
            .length === 1
        );
      });
      await until("permission card removed", () =>
        js(`!document.querySelector('section[aria-label="权限请求"]')`),
      );
    }
    await until("reply", () =>
      js(
        `[...document.querySelectorAll("[data-kind=assistant]")].some(b=>b.textContent===${JSON.stringify(`done ${label} ${text}`)})`,
      ),
    );
    await until("settled", async () => {
      const view = await read();
      return !view.pending && !view.turnActive && !view.composer;
    });
  }
  async function verifyWorkspaceFile(label, stale) {
    const view = await read();
    const target = {
      targetKey: view.targetKey,
      scope: view.workbench.scope,
      sessionId: view.sessionId,
    };
    const cancel = (readId) =>
      js(`window.koto.files(${JSON.stringify({ ...target, kind: "cancelRead", readId })})`);
    const get = (path, fields = target, readId = require("node:crypto").randomUUID()) =>
      js(`window.koto.files(${JSON.stringify({ ...fields, kind: "read", path, readId })})`);
    if (stale) await assert.rejects(get("same.txt", stale));
    await assert.rejects(get("../same.txt"));
    const file = await get("same.txt");
    assert.equal(file.document.text, label);
    const large = await get("large.txt");
    assert.equal(large.document.kind, "utf8");
    assert.equal(large.document.text, undefined);
    assert.equal(
      await js(
        `fetch(${JSON.stringify(large.document.url)}).then(r=>r.text()).then(text=>text.slice(2200000))`,
      ),
      label,
    );
    assert.equal((await get("absent.txt")).kind, "error");
    const prior = await get("image.png", target, "prior");
    const image = await get("image.png", target, "current");
    await cancel("prior");
    assert.ok(!image.document.base64);
    assert.ok(image.document.url.startsWith("koto-preview://document/"));
    const sample = await js(
      `fetch(${JSON.stringify(image.document.url)}).then(async r=>[r.headers.get("content-type"),(await r.arrayBuffer()).byteLength])`,
    );
    assert.deepEqual(sample, [
      "image/png",
      fs.statSync(join(home, label, "project", "image.png")).size,
    ]);
    await cancel("current");
    for (const doc of [prior, image])
      assert.equal(
        await js(
          `fetch(${JSON.stringify(doc.document.url)},{cache:"no-store"}).then(r=>r.ok,()=>false)`,
        ),
        false,
      );
    await js(`document.querySelector('[aria-label="浏览会话文件"]').click()`);
    await click("sample.pdf");
    await until("PDF canvas", () =>
      js('document.querySelector("canvas")?.getContext("2d").getImageData(2,2,1,1).data[0]===255'),
    );
    await click("关闭全部文件");
    return target;
  }
  async function signal(name) {
    fs.writeFileSync(join(home, name), "");
    await until(name, () => fs.existsSync(join(home, `${name}-done`)));
  }
  async function restored(text) {
    await until("draft", () =>
      js(`document.querySelector("[data-lexical-editor]")?.textContent===${JSON.stringify(text)}`),
    );
    await until("history", () => js('document.body.innerText.includes("done other one")'));
    assert.equal((await read()).machineId, other);
    assert.ok(!(await js('document.body.innerText.includes("done direct")')));
  }
  async function checkAttachment() {
    await until(
      "attachment reconciled",
      async () =>
        (await read()).rows.filter(
          (row) => row.kind === "user" && row.text === "upload offline attachment\noffline.txt",
        ).length === 1,
    );
  }
  async function tryBlocked(id, status) {
    await switchTo(id, false);
    await edit("must not send");
    const frozen = await read();
    assert.equal(frozen.mode, "cli");
    assert.equal(frozen.hubStatus, status);
    assert.equal(frozen.connected, false);
    assert.ok(frozen.sessionId);
    if (status === "waiting") assert.ok(frozen.machines.every((m) => !m.connected));
    assert.ok(
      await js(
        '[...document.querySelectorAll("button:disabled")].some(b=>b.textContent.trim()==="发送")',
      ),
    );
    const blocked = await js(
      `window.koto.local(${JSON.stringify({
        kind: "prompt",
        targetKey: frozen.targetKey,
        sessionId: frozen.sessionId,
        prompt: "must not send",
      })})`,
    );
    assert.ok(blocked.error && !blocked.pending);
  }
  async function reconnected() {
    await switchTo(other);
    await until("both devices restored", async () => {
      const view = await read();
      return (
        view.hubStatus === "connected" &&
        view.machines.length === 2 &&
        view.machines.every((m) => m.connected) &&
        view.machines.some((m) => m.local && m.machineId === direct) &&
        view.machines.some((m) => !m.local && m.machineId === other)
      );
    });
    await checkAttachment();
    await switchTo(direct);
    await until("deduplicated local history", async () => {
      const rows = (await read()).rows;
      return ["alpha", "beta"].every(
        (text) => rows.filter((row) => row.kind === "user" && row.text === text).length === 1,
      );
    });
  }
  await checkSetup(content, phase === "pair");
  if (phase === "pair") {
    assert.equal((await read()).mode, "embedded");
    await click("仅远程");
    await until("remote", async () => (await read()).mode === "remote");
    await click("粘贴配对链接");
    await until("directory", async () => (await read()).machines.length === 2);
    assert.ok(credential);
    const file = join(app.getPath("userData"), "connections", "desktop.json");
    assert.equal(fs.statSync(file).mode & 0o077, 0);
    for (const serialized of [fs.readFileSync(file, "utf8"), JSON.stringify(await read())]) {
      assert.ok(!serialized.includes(credential) && !serialized.includes(link));
    }
    const machines = (await read()).machines;
    assert.ok(machines.every((m) => !m.local));
    assert.equal(machines[0].name, machines[1].name);
    await switchTo(other);
    await send("other", "one", true);
    await switchTo(direct);
    await click("project");
    await click("Codex");
    assert.equal(
      await js('document.querySelector("bdi").textContent'),
      join(home, "direct", "project"),
    );
    assert.ok(!(await js('document.body.innerText.includes("done other")')));
    await edit("unrelated");
    await switchTo(other);
    await restored("");
    await edit("draft");
  } else if (phase === "locked") {
    await restored("draft");
    assert.equal((await read()).hubStatus, "reconnect");
    await until("repair", () => js('document.body.innerText.includes("重新配对")'));
    await edit("locked draft");
    await click("选择文件");
    await until("attached", async () => (await read()).composer?.attachments?.length === 1);
  } else if (phase === "cold") {
    await restored("locked draft");
    assert.equal((await read()).composer.attachments[0].filename, "offline.txt");
    const view = await read();
    assert.equal(view.mode, "remote");
    assert.equal(view.connected, false);
    assert.equal(view.hubStatus, "offline");
    await edit("upload offline attachment");
    assert.ok(
      await js(
        '[...document.querySelectorAll("button:disabled")].some(b=>b.textContent.trim()==="发送")',
      ),
    );
    await signal("online");
    await until("remote reconnect", async () => (await read()).connected);
    await restored("upload offline attachment");
    await send("other", "upload offline attachment");
    await checkAttachment();
  } else if (phase === "dual") {
    await restored("");
    await switchTo(other);
    await checkAttachment();
    await click("外部 CLI");
    await until("dual", async () => {
      const view = await read();
      return (
        view.mode === "cli" &&
        view.connected &&
        view.hubStatus === "connected" &&
        view.machines.length === 2
      );
    });
    const machines = (await read()).machines;
    assert.equal(machines.filter((m) => m.local).length, 1);
    assert.equal(machines.find((m) => m.local).machineId, direct);
    await send("direct", "alpha", true);
    const target = await verifyWorkspaceFile("direct");
    await terminals();
    await switchTo(other);
    await restored("");
    await verifyWorkspaceFile("other", target);
    await signal("offline");
    await until("disconnect", async () => !(await read()).connected);
    await tryBlocked(other, "offline");
    await switchTo(direct);
    await edit("beta");
    await send("direct", "beta");
    await signal("recoverHub");
    await reconnected();
  } else if (phase === "independent") {
    await until(
      "waiting for verified identity",
      async () => (await read()).hubStatus === "waiting",
    );
    await until("cached CLI session", () =>
      js('document.body.innerText.includes("done direct beta")'),
    );
    for (const id of [direct, other]) {
      await tryBlocked(id, "waiting");
    }
    await switchTo(direct, false);
    await signal("identify");
    await until("online", async () => (await read()).hubStatus === "connected");
    await switchTo(direct);
    await until(
      "reattached",
      async () =>
        (await read()).terminals?.items.filter((item) => item.status === "live").length === 2,
    );
    const panel = (await read()).terminals;
    assert.equal(panel.dock, "right");
    assert.equal(panel.collapsed, true);
    assert.deepEqual(
      panel.items.map((item) => item.pid),
      JSON.parse(fs.readFileSync(join(home, "pids"), "utf8")),
    );
    await realClick("打开终端");
    for (const n of [1, 0]) {
      await realClick("关闭终端");
      await until("closed", async () => (await read()).terminals?.items.length === n);
    }
    console.log(
      "Two isolated terminal PIDs preserved across movement, device switch and restart, both closed",
    );
    assert.equal((await read()).composer.prompt, "must not send");
    await switchTo(other);
    await restored("must not send");
    await signal("stopLocal");
    await until("local disconnect", async () =>
      (await read()).machines.some((m) => m.local && !m.connected),
    );
    await tryBlocked(direct, "connected");
    await switchTo(other);
    await edit("request permission");
    await send("other", "request permission");
    await signal("recoverLocal");
    await reconnected();
    assert.equal((await read()).composer.prompt, "must not send");
  } else {
    throw Error("unknown phase");
  }
  fs.writeFileSync(join(home, `${phase}-passed`), "");
}
app.once("browser-window-created", (_event, window) => {
  // Stub focus and the picker together so this test never needs the foreground.
  window.show = () => {};
  window.focus = () => {};
  window.webContents.setBackgroundThrottling(false);
  window.isFocused = () => true;
  window.webContents.once("did-finish-load", () =>
    check(window.webContents).then(
      () => app.exit(0),
      (err) => {
        console.error(err);
        app.exit(1);
      },
    ),
  );
});
require(
  join(
    home,
    process.argv.includes("--signed") ? "app.asar/main.cjs" : "apps/desktop/dist/app/main.cjs",
  ),
);
