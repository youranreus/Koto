// This driver runs only in the test process after the actual window shows the first user message.
const assert = require("node:assert/strict");
module.exports = async function runtimeUI({ mode, js, waitFor, click, visible }) {
  const question = mode === "ask" || mode === "text" || mode === "multi";
  const selector = question ? 'section[aria-label="补充提问"]' : 'section[aria-label="权限请求"]';
  const expectedTitle =
    mode === "text" ? "请补充信息" : mode === "decline" ? "运行命令" : "运行命令：git status";
  await waitFor(
    "runtime card",
    `document.querySelector('${selector}')?.querySelector("h3")?.textContent`,
  );
  assert.equal(await js(`document.querySelector('${selector} h3').textContent`), expectedTitle);
  if (question) {
    if (mode === "ask" || mode === "multi") await click("Test only");
    await js(`(()=>{
      const fields=document.querySelectorAll('${selector} textarea');
      const field=fields[0];
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(field,"review only");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    })()`);
    if (mode === "multi") {
      await js(`(()=>{
        const second = document.querySelector('textarea[aria-label="说明原因"]');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(second,"confirm");
        second.dispatchEvent(new Event("input",{bubbles:true}));
      })()`);
    }
    await click("提交回答");
  } else {
    assert.deepEqual(
      await js(
        `Array.from(document.querySelectorAll('${selector} button'),b=>b.textContent.trim()).sort()`,
      ),
      ["允许本次", "本会话允许", "始终允许", "拒绝"].sort(),
    );
    if (mode === "peer") visible();
    else
      await click(
        {
          stop: "停止",
          allow: "允许本次",
          session: "本会话允许",
          always: "始终允许",
          decline: "拒绝",
        }[mode],
      );
  }
  const expected = {
    allow: "权限请求 · 允许本次",
    session: "权限请求 · 本会话允许",
    always: "权限请求 · 始终允许",
    text: "补充提问已回答",
    decline: "权限请求 · 拒绝",
    peer: "权限请求 · 拒绝",
    stop: "本次执行已停止",
    ask: "补充提问已回答",
    multi: "补充提问已回答",
  }[mode];
  await waitFor(
    expected,
    `!document.querySelector('${selector}') && !Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='停止') && Array.from(document.querySelectorAll('[data-kind=step]')).some(s=>s.textContent===${JSON.stringify(expected)})`,
  );
  assert.deepEqual(
    await js("Array.from(document.querySelectorAll('[data-kind=user]'),x=>x.textContent)"),
    ["edit this project"],
  );
};
