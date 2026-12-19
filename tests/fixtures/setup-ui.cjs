const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

module.exports = async function checkSetup(content, firstLaunch) {
  const js = (source) => content.executeJavaScript(source);
  const needsSetup = () => js('window.koto.local({kind:"read"}).then(view => view.needsSetup)');
  assert.equal(await needsSetup(), firstLaunch, "Unexpected initial setup state");
  const deadline = Date.now() + 6000;
  if (firstLaunch) {
    let point;
    do {
      point = await js(`(() => {
        const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
        if (dialogs.length !== 1) return;
        const dialog = dialogs[0];
        const title = document.getElementById(dialog.getAttribute("aria-labelledby"));
        if (title?.textContent !== "初始设置") return;
        const skip = [...dialog.querySelectorAll("button:enabled")].find(b => b.textContent === "跳过" || b.textContent === "暂不配置，直接进入工作台");
        if (!skip) return;
        const rect = skip.getBoundingClientRect();
        const x = Math.floor(rect.x + rect.width / 2);
        const y = Math.floor(rect.y + rect.height / 2);
        if (skip.contains(document.elementFromPoint(x, y))) return {x, y};
      })()`);
      if (point) break;
      await delay(25);
    } while (Date.now() < deadline);
    assert.ok(point, "Missing clickable skip button in initial setup");
    for (const type of ["mouseMove", "mouseDown", "mouseUp"])
      content.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
  }
  while (
    await js(
      '!document.querySelector("main aside") || !!document.querySelector("[role=dialog], [role=alertdialog]")',
    )
  ) {
    assert.ok(Date.now() < deadline, "Workspace blocked after initial setup");
    await delay(25);
  }
  assert.equal(await needsSetup(), false);
};
