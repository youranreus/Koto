// Test-only stock Electron host. Keep the real main, preload and renderer bundles intact.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const { join, basename } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app } = require("electron");

const [, , home, mode] = process.argv;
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
app.dock?.hide();

async function check(content) {
  assert.equal(app.getPath("userData"), join(home, "Koto Desktop"));
  const js = (source) => content.executeJavaScript(source);
  async function waitFor(name, condition) {
    const deadline = Date.now() + 6000;
    do {
      if (await js(condition)) return;
      const error = await js('document.querySelector("[role=alert]")?.textContent');
      if (error) throw Error(`${name}: ${error}`);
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
  if (mode === "first") {
    await click("稍后设置");
    await click("继续设置");
    await click("连接本机");
    await click("project");
    await click("Codex");
    await click("Test model");
    await js(`(()=>{
   const field=document.querySelector("textarea");
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,"edit this project");
   field.dispatchEvent(new Event("input",{bubbles:true}));
  })()`);
    await click("发送");
    await waitFor(
      "created",
      'document.querySelector("[data-kind=user]")?.textContent==="edit this project" && !document.querySelector("[role=status]")',
    );
    fs.writeFileSync(join(home, "sent"), "");
    await waitFor(
      "stream",
      'document.querySelector("[data-kind=assistant]")?.textContent==="writing" && document.querySelector("[data-kind=step]")?.textContent.includes("write file")',
    );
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
    await click("重新连接");
  }
  await waitFor(
    "reply",
    'document.querySelector("[data-kind=assistant]")?.textContent==="writing done"',
  );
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
  fs.writeFileSync(join(home, mode), "", { flag: "wx" });
  console.log("Local desktop UI verified:", mode);
}

app.once("browser-window-created", (_event, window) => {
  window.webContents.once("did-finish-load", () => {
    check(window.webContents).then(
      () => app.exit(0),
      (error) => {
        console.error(error);
        app.exit(1);
      },
    );
  });
});
require(join(home, "app/main.cjs"));
