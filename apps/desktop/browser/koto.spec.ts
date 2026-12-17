import { expect, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { Intent, View } from "../src/access.ts";

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());
test("组词不发送，失败保留输入，已建会话只刷新详情并按原会话追问", async ({ page }) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    let listener: (v: View) => void;
    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "local",
      directory: {
        items: [],
        locations: [
          {
            machineId: "local",
            machine: "本机",
            online: true,
            projects: [{ id: "p", name: "示例", path: "/test/example" }],
          },
          {
            machineId: "remote",
            machine: "工作室",
            online: true,
            projects: [
              { id: "q", name: "示例", path: "/studio/example" },
              { id: "r", name: "笔记", path: "/studio/notes" },
            ],
          },
        ],
      },
      projects: [{ id: "p", name: "示例", path: "/test/example" }],
      projectId: "p",
      composerTarget: { projectId: "p" },
      workspaceOptions: {
        git: true,
        projectId: "p",
        path: "/test/example",
        currentBranch: "main",
        localBranches: ["main", "feature"],
        branches: ["main", "feature"],
        worktrees: [],
      },
      rows: [],
      detail: "idle",
      pending: false,
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [
            { id: "m", name: "测试模型", levels: [{ value: "high", label: "high" }] },
            { id: "other", name: "备用模型" },
          ],
        },
      ],
    };
    let failed = false;
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen(fn: typeof listener) {
          listener = fn;
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          if (intent.kind === "startSession") {
            const machine = view.directory?.locations.find((m) => m.machineId === intent.machineId);
            if (!machine) throw Error("未知机器");
            view = {
              ...view,
              machineId: machine.machineId,
              projects: machine.projects,
              projectId: intent.projectId,
              targetKey: machine.machineId,
              composerTarget: { projectId: intent.projectId },
            };
          }
          if (intent.kind === "send") {
            if (!failed) {
              failed = true;
              return { ...view, error: "发送失败" };
            }
            view = {
              ...view,
              sessionId: "s",
              session: { title: "首次", cwd: "/test/example" },
              composerTarget: { projectId: "p", sessionId: "s" },
              detail: "failed",
              strategy: {
                harnessId: "codex",
                model: "m",
                runtimeMode: "approval-required",
                levels: [],
                settled: false,
              },
            };
          }
          if (intent.kind === "refresh") {
            view = {
              ...view,
              detail: "ready",
              tokenUsage: {
                totalTokens: 500,
                inputTokens: 400,
                outputTokens: 100,
                contextTokens: 180,
                modelContextWindow: 1000,
              },
              workspaceOptions: {
                git: true,
                projectId: "p",
                path: "/test/example",
                currentBranch: "main",
                localBranches: ["main", "feature"],
                branches: ["main", "feature"],
                worktrees: [],
              },
              rows: [
                { kind: "assistant", id: "response", text: "**收到**\n\n```js\nlet a = 1\n```" },
              ],
            };
            listener({ ...view, revision: 10 });
            listener({ ...view, revision: 9, rows: [] });
          }
          return view;
        },
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const input = page.getByRole("textbox", { name: "消息" });
  await expect(page.locator("nav .mind")).toContainText("助理");
  await expect(page.locator("nav footer")).toContainText("本机");
  await expect(page.locator(".navTools [aria-label=搜索会话]")).toBeDisabled();
  await expect(page.locator(".chatBar .actions")).toHaveCount(0);
  await expect(page.locator(".composerPlusBtn")).toBeEnabled();
  await expect(page.locator(".composerExpandedStack")).toBeVisible();
  await input.fill("保留草稿");
  await page.getByLabel("选择机器").click();
  await page.getByRole("menuitem", { name: "工作室" }).click();
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/studio/example");
  await page.getByLabel("选择项目").click();
  await expect(page.getByRole("menu")).not.toContainText("/studio/");
  await page.getByRole("menuitem", { name: "工作室" }).hover();
  await page.getByRole("menu").last().getByRole("menuitem", { name: /笔记/ }).click();
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/studio/notes");
  await expect(input).toHaveText("保留草稿");
  expect(calls.filter((i) => i.kind === "startSession").at(-1)).toMatchObject({
    machineId: "remote",
    projectId: "r",
    projectPath: "/studio/notes",
  });
  await page.getByLabel("选择机器").click();
  await page.getByRole("menuitem", { name: "本机" }).click();
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/test/example");
  expect(calls.some((i) => i.kind === "send")).toBe(false);
  await expect(page.locator(".composer").getByText("完全访问")).toHaveCount(0);
  await page.getByLabel("选择项目").click();
  await page.getByRole("menuitem", { name: "使用现有项目…" }).hover();
  await expect(page.getByRole("menuitem", { name: "添加现有文件夹" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator(".branchPicker").click();
  await page.getByRole("menuitem", { name: "feature" }).click();
  await expect(page.locator(".branchPicker")).toHaveText("feature");
  expect(calls.some((i) => i.kind === "checkoutBranch")).toBe(false);
  await page.getByLabel("设置", { exact: true }).click();
  await expect(page.getByLabel("新会话默认权限")).toContainText("完全访问");
  await page.keyboard.press("Escape");
  await page.getByLabel("选择模型与思考深度").click();
  await page.getByRole("menuitem", { name: /模型/ }).hover();
  await page.getByPlaceholder("搜索模型").fill("测试");
  await expect(page.getByRole("menuitemradio")).toHaveCount(1);
  await expect(page.getByRole("menuitemradio")).toHaveText("测试模型");
  await page.getByRole("menuitemradio").click();
  await page.getByLabel("选择模型与思考深度").click();
  await page.getByRole("menuitem", { name: /思考深度/ }).hover();
  await page.getByRole("menuitemradio", { name: "high" }).click();
  await input.fill("口令");
  await input.dispatchEvent("compositionstart");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await input.dispatchEvent("compositionend");
  await expect(input).toHaveText("口令");
  await input.press("Enter");
  await expect(page.getByRole("alert")).toContainText("发送失败");
  await expect(input).toHaveText("口令");
  await input.press("Enter");
  await expect(page.locator(".composerFooter")).toBeVisible();
  const footerHeight = await page.locator(".composerFooter").evaluate((el) => el.clientHeight);
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(page.locator(".richMarkdown strong")).toContainText("收到");
  await expect(page.locator(".richMarkdown")).toContainText("let a = 1");
  expect(calls.find((i) => i.kind === "draft")).toMatchObject({
    runtimeMode: "full-access",
    thinkingLevel: "high",
    createWorktree: { branch: "feature", createBranch: false },
  });
  await expect(page.getByLabel("上下文用量 18%")).toBeVisible();
  expect(await page.locator(".composerFooter").evaluate((el) => el.clientHeight)).toBe(
    footerHeight,
  );
  await expect(page.locator(".composerFooter")).not.toContainText("/test/example");
  await page.locator(".branchPicker").click();
  await page.getByRole("menuitem", { name: "feature" }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "checkoutBranch", branch: "feature", sessionId: "s" });
  await input.fill("口令是什么");
  await input.press("Enter");
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "prompt", sessionId: "s", prompt: "口令是什么" });
  expect(calls.filter((c) => c.kind === "send")).toHaveLength(2);
});

test("真实入口缺少桥接时停止，不加载模拟会话", async ({ page }) => {
  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator("body")).toContainText("无法连接本机后台服务");
  await expect(page.getByRole("textbox", { name: "消息" })).toHaveCount(0);
});

test("浏览器模拟使用同一输入框，两个回合保留同一会话标识", async ({ page }) => {
  await page.goto(`${server.url}/app?desktop=mock`);
  await page.locator(".navTools [aria-label=新建会话]").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".chat[data-new-session]")).toBeVisible();
  const chat = await page.locator(".chat").boundingBox();
  const box = await page.locator("[data-composer-box]").boundingBox();
  if (!chat || !box) throw Error("找不到新会话输入框");
  expect(Math.abs(box.y + box.height / 2 - chat.y - chat.height / 2)).toBeLessThan(2);
  expect(Math.abs(box.x + box.width / 2 - chat.x - chat.width / 2)).toBeLessThan(2);
  const input = page.getByRole("textbox", { name: "消息" });
  await expect(input).toBeFocused();
  await input.fill("首次测试");
  await input.press("Enter");
  await expect(page.locator(".richMarkdown")).toContainText("已收到模拟消息");
  const session = await page.locator(".desktop").getAttribute("data-session");
  await expect(input).toBeEditable();
  await input.fill("追问");
  await input.press("Enter");
  await expect(page.locator(".richMarkdown").last()).toContainText("模拟回复：已收到「追问」");
  expect(await page.locator(".desktop").getAttribute("data-session")).toBe(session);
  await expect(page.locator(".navTools [aria-label=新建会话]")).toBeEnabled();
  await page.keyboard.press("Control+n");
  await expect(page.getByLabel("选择项目")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(input).toBeEmpty();
});

test("多行输入自动增高，思考与增量正文交替，滚动不改变正文横坐标", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const view: View = {
      revision: 1,
      targetKey: "local",
      connected: true,
      projectId: "p",
      projects: [{ id: "p", name: "工作区", path: "/example" }],
      sessionId: "s",
      session: { title: "对话", cwd: "/example" },
      strategy: {
        harnessId: "codex",
        model: "model",
        levels: [],
        runtimeMode: "full-access",
        settled: false,
      },
      rows: [{ kind: "user", text: "开始", id: "u" }],
      detail: "ready",
      pending: false,
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "model", name: "Example" }] }],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        local: async () => view,
        listen: (fn: (next: View) => void) => {
          window.addEventListener("test-update", (e) => {
            const { text, done, step } = (e as CustomEvent).detail;
            fn({
              ...view,
              revision: ++view.revision,
              turnActive: !done,
              rows: [
                ...view.rows,
                ...(step ? [step] : []),
                ...(text
                  ? [
                      {
                        kind: "assistant" as const,
                        text,
                        id: "a",
                        ...(!done ? { status: "running" as const } : {}),
                      },
                    ]
                  : []),
              ],
            });
          });
          return () => {};
        },
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("一行\n".repeat(15));
  await expect.poll(() => input.evaluate((el) => el.clientHeight)).toBe(200);
  const inset = await input.evaluate((el) => {
    const box = el.closest(".composer");
    if (!box) throw Error();
    return box.getBoundingClientRect().right - el.getBoundingClientRect().right;
  });
  expect(inset).toBeLessThanOrEqual(1);
  for (const area of [input, page.locator(".history"), page.locator(".scroll")]) {
    expect(await area.evaluate((el) => getComputedStyle(el, "::-webkit-scrollbar").width)).toBe(
      "8px",
    );
  }
  await input.fill("");
  await expect(page.locator(".composerCompactRow")).toBeVisible();
  const update = (text: string, done = false, step?: View["rows"][number]) =>
    page.evaluate(
      (detail) => {
        window.dispatchEvent(new CustomEvent("test-update", { detail }));
      },
      { text, done, step },
    );
  const planning = page.getByText("正在规划下一步", { exact: true });
  const thinking = page.getByText("思考中", { exact: true });
  await update("");
  await expect(planning).toBeVisible();
  await update("", false, {
    kind: "step",
    id: "t",
    status: "running",
    title: "思考过程",
    text: "分析",
  });
  await expect(thinking).toHaveCount(1);
  await expect(planning).toHaveCount(0);
  await update("", false, { kind: "step", id: "r", status: "running", text: "读取文件" });
  await expect(thinking).toHaveCount(0);
  await expect(planning).toHaveCount(0);
  await update("", false, { kind: "step", id: "r", status: "success", text: "已读取文件" });
  await expect(planning).toBeVisible();
  await update("第一段");
  await expect(planning).toHaveCount(0);
  await expect(thinking).toHaveCount(0);
  const first = page.locator(".streamDelta").first();
  await expect(first).toHaveCSS("animation-name", "koto-stream-in");
  const old = await first.elementHandle();
  const left = () => page.locator(".lane").evaluate((el) => el.getBoundingClientRect().left);
  const before = await left();
  await update("第一段继续");
  await expect(page.locator(".streamDelta").last()).toHaveText("继续");
  expect(await old?.evaluate((el) => el.isConnected)).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(first).toHaveCSS("animation-name", "none");
  await update(`第一段继续${"内容很长".repeat(800)}`, true);
  await expect(page.locator(".streamDelta")).toHaveCount(0);
  await expect
    .poll(() => page.locator(".chat .scroll").evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);
  expect(await left()).toBe(before);
  await expect(thinking).toHaveCount(0);
});

test("生成中展开工具、切换模型、在光标处插入文件与技能并发送引导", async ({ page }) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    const title = `/bin/zsh -lc 'cat > "读后感.md" <<EOF\n${"长篇正文".repeat(500)}\nEOF'`;
    const view: View = {
      revision: 1,
      targetKey: "local",
      connected: true,
      projectId: "p",
      projects: [{ id: "p", name: "工作区", path: "/test" }],
      sessionId: "s",
      session: { title: "对话", cwd: "/test" },
      detail: "ready",
      pending: false,
      turnActive: true,
      stopTarget: { sessionId: "s", turnId: "t" },
      strategy: {
        harnessId: "codex",
        model: "m",
        levels: [],
        runtimeMode: "full-access",
        settled: false,
      },
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [
            { id: "m", name: "当前" },
            { id: "new", name: "备用" },
          ],
        },
      ],
      rows: [
        { kind: "user", text: "开始", id: "u" },
        {
          kind: "step",
          text: title,
          toolTitle: title,
          toolKind: "execute",
          id: "t",
          status: "running",
        },
      ],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: (fn: (v: View) => void) => {
          window.addEventListener("turn-finished", () => {
            view.turnActive = false;
            view.revision++;
            fn({ ...view });
          });
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          if (intent.kind === "strategy" && view.strategy && intent.model)
            view.strategy.model = intent.model;
          if (intent.kind === "prompt")
            view.rows = [
              ...view.rows,
              { kind: "user", id: "g", text: intent.prompt, steered: true },
            ];
          view.revision++;
          return { ...view };
        },
        complete: async ({ kind, query }: { kind: string; query: string }) =>
          query
            ? []
            : kind === "file"
              ? [
                  { kind: "file", label: "a.ts", token: "[a.ts](a.ts)" },
                  { kind: "file", label: "b.ts", token: "[b.ts](src/b.ts)" },
                ]
              : [
                  { kind: "command", label: "help", token: "/help" },
                  {
                    kind: "skill",
                    label: "ask-matt",
                    displayName: "Ask Matt",
                    token: "$ask-matt",
                    scope: "project",
                  },
                ],
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const tool = page.locator(".stepRowTrigger");
  await expect(tool).toContainText('正在运行cat > "读后感.md"');
  await expect(tool.locator(".shimmerText")).toBeVisible();
  await expect(page.getByText(/长篇正文/)).toHaveCount(0);
  await tool.click();
  await expect(page.locator("[data-step-detail='true']")).toContainText("长篇正文");
  await tool.click();
  await page.getByLabel("选择模型与思考深度").click();
  await page.getByRole("menuitem", { name: /模型/ }).hover();
  await page.getByRole("menuitemradio", { name: "备用" }).click();
  await expect(page.getByLabel("选择模型与思考深度")).toContainText("下轮生效");
  expect(calls.some((intent) => intent.kind === "strategy")).toBe(false);
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("aaa");
  await page.keyboard.insertText("/");
  const option = page.getByRole("option", { name: /Ask Matt/ });
  await expect(option).toContainText("项目");
  await expect(option.locator("span").getByText("Ask Matt", { exact: true })).toHaveCSS(
    "font-weight",
    "400",
  );
  await option.click();
  const endChip = input.locator('[data-chip="Ask Matt"]');
  await expect(endChip).toHaveText("Ask Matt");
  await input.press("ArrowLeft");
  await expect(endChip).toHaveAttribute("data-selected", "true");
  await input.press("ArrowLeft");
  await page.keyboard.insertText("X");
  await expect(input).toHaveText("aaaXAsk Matt");
  await input.press("ArrowRight");
  await expect(endChip).toHaveAttribute("data-selected", "true");
  await input.press("Backspace");
  await expect(input).toHaveText("aaaX");
  await input.fill("前后");
  await input.press("ArrowLeft");
  await page.keyboard.insertText("@");
  await expect(page.getByRole("option")).toHaveCount(2);
  await input.press("ArrowDown");
  await expect(page.locator("[role=option][aria-selected=true]")).toContainText("b.ts");
  await input.press("Enter");
  await expect(input.locator("[data-chip]")).toHaveAttribute("data-chip", "b.ts");
  await page.keyboard.insertText("/");
  await expect(page.getByRole("option")).toHaveCount(2);
  await input.press("ArrowUp");
  await input.press("Enter");
  await expect(input.locator("[data-chip]")).toHaveCount(2);
  const skill = input.locator('[data-chip="Ask Matt"]');
  await input.press("ArrowLeft");
  await expect(skill).toHaveAttribute("data-selected", "true");
  await input.press("ArrowLeft");
  await expect(skill).toHaveAttribute("data-selected", "false");
  await input.press("ArrowRight");
  await expect(skill).toHaveAttribute("data-selected", "true");
  await input.press("ArrowRight");
  await expect(skill).toHaveAttribute("data-selected", "false");
  await expect(page.getByRole("button", { name: "停止生成" })).toBeVisible();
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeEnabled();
  await input.press("Enter");
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "prompt", sessionId: "s", prompt: "前[b.ts](src/b.ts) $ask-matt 后" });
  await expect(page.getByText("引导", { exact: true })).toBeVisible();
  await expect(page.locator(".userBubble [data-mention-kind=file]")).toHaveText("b.ts");
  await expect(page.locator(".userBubble [data-mention-kind=skill]")).toHaveText("Ask Matt");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("turn-finished"));
  });
  await expect.poll(() => calls.at(-1)).toMatchObject({ kind: "strategy", model: "new" });
  await expect(page.getByLabel("选择模型与思考深度")).not.toContainText("下轮生效");
  await input.fill("@missing");
  await expect(page.getByText("未找到文件")).toBeVisible();
  await input.press("Escape");
  await expect(page.getByText("未找到文件")).toHaveCount(0);
  await input.fill("/rev");
  await page.getByRole("option", { name: /review/ }).click();
  await expect(input.locator("[data-chip]")).toHaveAttribute("data-chip", "/review");
  await expect(input.locator("[data-chip]")).toHaveAttribute("title", /请审查当前变更/);
  expect(calls.filter((intent) => intent.kind === "prompt")).toHaveLength(1);
});

test("加号调用原生选取，取消不改输入，支持移除和单独发送附件", async ({ page }) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    let cancelled = false;
    const view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      projectId: "p",
      projects: [{ id: "p", name: "工作区", path: "/test" }],
      sessionId: "s",
      session: { title: "测试", cwd: "/test" },
      composerTarget: { projectId: "p", sessionId: "s" },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m", name: "测试模型" }] }],
      strategy: {
        harnessId: "codex",
        model: "m",
        levels: [],
        runtimeMode: "full-access",
        settled: false,
      },
      rows: [],
      detail: "ready",
      pending: false,
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: () => () => {},
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          if (intent.kind === "attachFile") {
            if (!cancelled) cancelled = true;
            else
              view.composer = {
                projectId: "p",
                sessionId: "s",
                prompt: "",
                attachments: [{ id: "attachment", filename: "说明.md", sizeBytes: 12 }],
              };
          } else if (intent.kind === "removeAttachment" || intent.kind === "prompt")
            view.composer = undefined;
          return { ...view, revision: ++view.revision };
        },
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const input = page.getByRole("textbox", { name: "消息" });
  const add = page.getByRole("button", { name: "添加附件", exact: true });
  const remove = page.getByRole("button", { name: "移除附件 说明.md" });
  await input.fill("保留");
  await add.click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "attachFile", targetKey: "local", projectId: "p", sessionId: "s" });
  await expect(input).toHaveText("保留");
  await expect(remove).toHaveCount(0);
  await add.click();
  await remove.click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "removeAttachment", attachmentId: "attachment" });
  await input.fill("");
  await add.click();
  await expect(remove).toBeVisible();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "prompt", sessionId: "s", prompt: "", attachmentIds: ["attachment"] });
  await expect(remove).toHaveCount(0);
});

test("单行文件标签的悬停底色不会从气泡内复制按钮上方漏出", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: () => () => {},
        local: async () => ({
          revision: 1,
          targetKey: "local",
          connected: true,
          projectId: "p",
          projects: [{ id: "p", name: "工作区", path: "/example" }],
          sessionId: "s",
          session: { title: "测试", cwd: "/example" },
          rows: [{ id: "u", kind: "user", text: "你好 [《羊脂球》读后感.md](book.md)" }],
          detail: "ready",
          pending: false,
          harnesses: [],
        }),
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const bubble = page.locator(".userBubble");
  const file = bubble.locator("[data-mention-kind=file]");
  const copy = bubble.getByRole("button", { name: "复制用户消息" });
  await file.hover();
  await expect(copy).toBeVisible();
  const body = bubble.locator(".userBubbleBody");
  await expect(body).toHaveAttribute("data-single-line", "true");
  await expect
    .poll(() =>
      body.evaluate((el) => getComputedStyle(el).maskImage.match(/linear-gradient/g)?.length),
    )
    .toBe(1);
  const box = await bubble.boundingBox();
  const action = await copy.boundingBox();
  if (!box || !action) throw Error("未显示消息或复制按钮");
  expect(box.x + box.width - action.x - action.width).toBeCloseTo(8);
  expect(action.y + action.height / 2).toBeCloseTo(box.y + box.height / 2, 1);
  await expect(bubble.locator(".userBubbleHoverAction")).toHaveCSS("opacity", "1");
  // Include the entire height above and below the copy icon. Completely hiding
  // the file must not change any pixels in this strip.
  const shot = () =>
    page.screenshot({
      animations: "disabled",
      clip: { x: action.x, y: box.y, width: action.width, height: box.height },
    });
  const actual = await shot();
  await file.evaluate((el) => {
    el.style.opacity = "0";
  });
  expect(actual.equals(await shot())).toBe(true);
});

test("新建和首发时输入框高度平滑变化，图标和文字保持原始尺寸", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${server.url}/app?desktop=mock`);
  const button = page.locator(".composerPlusBtn");
  await expect(button).toBeVisible();
  for (const step of ["new", "send"]) {
    if (step === "send") await page.getByRole("textbox", { name: "消息" }).fill("测试");
    const samples = page.evaluate(async () => {
      const frames = [];
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        const el = document.querySelector<HTMLElement>(".composerPlusBtn");
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const surface = el.closest(".composer");
        const label = surface?.querySelector(".modelTriggerPrimary");
        if (!surface || !label) continue;
        frames.push({
          y: Math.round(rect.y),
          width: rect.width,
          height: rect.height,
          surfaceHeight: Math.round(surface.getBoundingClientRect().height),
          labelHeight: label.getBoundingClientRect().height,
        });
      } while (performance.now() - start < 800);
      return frames;
    });
    if (step === "new") await page.locator(".navTools [aria-label=新建会话]").click();
    else await page.keyboard.press("Enter");
    const frames = await samples;
    expect(new Set(frames.map((f) => f.y)).size).toBeGreaterThan(2);
    expect(new Set(frames.map((f) => f.surfaceHeight)).size).toBeGreaterThan(2);
    for (const frame of frames) {
      expect(frame.labelHeight).toBeCloseTo(frames[0]?.labelHeight ?? 0, 1);
      expect(frame.width).toBeCloseTo(32, 1);
      expect(frame.height).toBeCloseTo(32, 1);
    }
  }
});

test("切换会话等待详情后交叉淡化，侧栏常驻且新建不闪空态", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    const items = ["a", "b"].map((id) => ({
      machineId: "local",
      projectId: "p",
      sessionId: id,
      title: id,
      machine: "本机",
      project: "示例",
      path: "/test",
      tool: "Codex",
      settled: false,
      online: true,
      updatedAt: "2026-12-17T12:00:00Z",
    }));
    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      projectId: "p",
      projects: [{ id: "p", name: "示例", path: "/test" }],
      directory: { items, locations: [] },
      sessionId: "a",
      session: { title: "a", cwd: "/test" },
      detail: "ready",
      pending: false,
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [
            { id: "m", name: "测试模型" },
            { id: "b", name: "另一模型" },
          ],
        },
      ],
      rows: [{ kind: "user", id: "a", text: "原会话内容" }],
    };
    let publish: (next: View) => void;
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen(fn: typeof publish) {
          publish = fn;
          return () => {};
        },
        async local(intent: Intent) {
          if (intent.kind === "openProject" || intent.kind === "newSession") {
            publish({
              ...view,
              revision: ++view.revision,
              sessionId: undefined,
              rows: [],
              detail: "idle",
            });
            await new Promise((resolve) => setTimeout(resolve, 100));
            view =
              intent.kind === "openProject"
                ? {
                    ...view,
                    revision: view.revision + 1,
                    sessionId: "b",
                    strategy: {
                      harnessId: "codex",
                      model: "b",
                      levels: [],
                      runtimeMode: "full-access",
                      settled: false,
                    },
                    session: { title: "b", cwd: "/test" },
                    rows: [{ kind: "user", id: "b", text: "目标会话内容" }],
                  }
                : {
                    ...view,
                    revision: view.revision + 1,
                    sessionId: undefined,
                    session: undefined,
                    rows: [],
                    detail: "idle",
                  };
          }
          return view;
        },
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.getByText("原会话内容")).toBeVisible();
  const controls = await page
    .locator(
      "nav .history, .navTools [aria-label=新建会话], .composer, .composerModelTrigger, .composerPlusBtn, .composer [role=textbox]",
    )
    .elementHandles();
  expect(controls).toHaveLength(6);
  const sample = () =>
    page.evaluate(async () => {
      const frames = [];
      const start = performance.now();
      while (performance.now() - start < 800) {
        await new Promise(requestAnimationFrame);
        const list = document.querySelector("nav .session");
        const visible = Array.from(
          document.querySelectorAll(".scroll:has(.codingTranscript)"),
          (el) => Number(getComputedStyle(el).opacity),
        );
        const controls = Array.from(
          document.querySelectorAll(
            ".navTools [aria-label=新建会话], .composerModelTrigger, .composerPlusBtn",
          ),
          (el) => {
            let opacity = 1;
            for (let node: Element | null = el; node; node = node.parentElement)
              opacity *= Number(getComputedStyle(node).opacity);
            return opacity;
          },
        );
        frames.push({ opacity: list && getComputedStyle(list).opacity, visible, controls });
      }
      return frames;
    });
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("上一个会话的草稿");
  await input.fill("");
  const samples = sample();
  await page.locator("nav .session").last().click();
  await expect(page.getByText("目标会话内容")).toBeVisible();
  const frames = await samples;
  expect(frames.every((f) => f.opacity === "1" && f.visible.some((v) => v > 0))).toBe(true);
  expect(frames.some((f) => f.visible.length === 2 && f.visible.every((v) => v > 0 && v < 1))).toBe(
    true,
  );
  await expect(page.locator(".modelTriggerPrimary")).toHaveText("另一模型");
  await input.press("ControlOrMeta+z");
  await expect(input).toBeEmpty();
  const creation = sample();
  await page.locator(".navTools [aria-label=新建会话]").click();
  await expect(page.getByLabel("选择项目")).toBeVisible();
  await expect(page.locator(".scroll")).toHaveCount(0);
  await expect(page.locator(".modelTriggerPrimary")).toHaveText("测试模型");
  const all = [...frames, ...(await creation)];
  expect.soft([...new Set(all.map((f) => f.controls.join(",")))]).toEqual(["1,1,1"]);
  expect(
    await Promise.all(controls.map((handle) => handle.evaluate((el) => el.isConnected))),
  ).toEqual(Array(6).fill(true));
});

test("生成中可切换会话和新建，后台回复继续写入原会话", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-17T12:00:00Z") });
  await page.goto(`${server.url}/app?desktop=mock`);
  const create = page.locator(".navTools [aria-label=新建会话]");
  await create.click();
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("后台生成测试");
  await page.clock.pauseAt(new Date("2026-12-17T12:01:00Z"));
  await input.press("Enter");
  const stop = page.getByRole("button", { name: "停止生成" });
  await expect(stop).toBeVisible();
  const running = page.locator("nav .session", { hasText: "后台生成测试" });
  const settledToggle = page.locator("section[data-session-group='已完成'] .historyDockToggle");
  if ((await settledToggle.getAttribute("aria-expanded")) === "false") {
    await settledToggle.click();
  }
  const other = page.locator("nav .session", { hasText: "核对按钮与浮层间距" });
  await expect(other).toBeEnabled({ timeout: 1000 });
  await other.click();
  await expect(page.locator(".desktop")).toHaveAttribute("data-session", "mock-session-2");
  await expect(stop).toHaveCount(0);
  await running.click();
  await expect(stop).toBeVisible();
  await expect(create).toBeEnabled();
  await create.click();
  await expect(page.getByLabel("选择项目")).toBeVisible();
  await expect(input).toBeEmpty();
  await page.clock.runFor(1000);
  await expect(page.getByLabel("选择项目")).toBeVisible();
  await running.click();
  await expect(page.locator(".richMarkdown")).toContainText("你可以继续追问");
  await expect(stop).toHaveCount(0);
});

test("M2 真实工具流、实时预览、审批与自由回答、停止中止与继续追问", async ({ page }) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    let publish: (v: View) => void;
    let view: View = {
      revision: 1,
      targetKey: "local",
      connected: true,
      projectId: "p",
      projects: [{ id: "p", name: "工作区", path: "/repo" }],
      sessionId: "s1",
      session: { title: "真实编码", cwd: "/repo" },
      detail: "ready",
      pending: false,
      turnActive: true,
      stopTarget: { sessionId: "s1", turnId: "t1" },
      strategy: {
        harnessId: "codex",
        model: "m1",
        levels: [],
        runtimeMode: "approval-required",
        settled: false,
      },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m1", name: "Codex" }] }],
      rows: [
        { id: "u1", kind: "user", text: "修改 demo.ts 并运行测试", timestamp: 1000 },
        {
          id: "t1:tool:r1",
          kind: "step",
          toolCallId: "r1",
          toolKind: "execute",
          toolTitle: "cat src/demo.ts",
          toolStatus: "completed",
          status: "success",
          text: "已完成 · cat src/demo.ts",
          startedAtMs: 1100,
          completedAtMs: 1300,
          toolData: {
            command: "cat src/demo.ts",
            commandActions: [
              { type: "read", command: "cat src/demo.ts", name: "demo.ts", path: "src/demo.ts" },
            ],
            output: "export const a = 1;\n",
            exitCode: 0,
          },
        },
        {
          id: "t1:tool:c1",
          kind: "step",
          toolCallId: "c1",
          toolKind: "execute",
          toolTitle: "pnpm test",
          toolStatus: "in_progress",
          status: "running",
          text: "执行中 · pnpm test",
          startedAtMs: 1400,
          toolData: {
            command: "pnpm test",
            cwd: "/repo",
            output: "\u001b[32mRunning 2 tests...\u001b[0m\n",
          },
        },
      ],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen(fn: typeof publish) {
          publish = fn;
          window.addEventListener("m2-update", (e) => {
            const patch = (e as CustomEvent).detail as Partial<View>;
            view = { ...view, ...patch, revision: ++view.revision };
            publish(view);
          });
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          return view;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Live preview (zL 144px) shows active steps while ActivityGroup is running, and clicking tail/preview pins open
  const peek = page.locator("[data-step-peek='true']");
  await expect(peek).toBeVisible();
  await expect(peek).toContainText("已读取");
  await expect(peek).toContainText("demo.ts");
  await expect(peek).toContainText("正在运行");
  await expect(peek).toContainText("pnpm test");

  // Click nested running shell row inside live preview -> pins group open AND expands shell card with ANSI-stripped live output!
  await peek.getByRole("button", { name: /正在运行.*pnpm test/ }).click();
  await expect(page.locator("[data-activity-group='true']")).toHaveAttribute("data-open", "true");
  await expect(page.locator(".stepShellOutput")).toContainText("Running 2 tests...");

  // 2. Pending permission approval card with capability-backed scopes & file diff preview
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "req-edit-1",
              kind: "permission",
              title: "应用文件更改",
              message: "需要允许修改工作区文件 src/demo.ts",
              decisions: ["accept", "acceptForSession", "acceptAlways", "decline"],
              toolCall: {
                toolCallId: "e1",
                title: "Apply file changes",
                kind: "edit",
                toolData: {
                  changes: [
                    {
                      path: "src/demo.ts",
                      kind: "update",
                      diff: "@@ -1,1 +1,2 @@\n export const a = 1;\n+export const b = 2;\n",
                    },
                  ],
                },
              },
            },
          ],
        },
      }),
    );
  });

  const approvalCard = page.locator("[data-pending-approval='current']");
  await expect(approvalCard).toBeVisible();
  await expect(approvalCard).toHaveAttribute("data-approval-kind", "fileChange");
  await expect(approvalCard).toContainText("src/demo.ts");
  await expect(approvalCard.locator("[data-inline-diff='true']")).toContainText(
    "export const b = 2;",
  );
  await expect(approvalCard.getByRole("button", { name: "跳过" })).toBeVisible();
  await expect(approvalCard.getByRole("button", { name: "本会话允许" })).toBeVisible();
  await expect(approvalCard.getByRole("button", { name: "始终允许" })).toBeVisible();
  await approvalCard.getByRole("button", { name: "允许", exact: true }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "answer",
      sessionId: "s1",
      turnId: "t1",
      requestId: "req-edit-1",
      decision: "accept",
    });

  // 2b. Shell approval strips `/bin/zsh -lc` wrapper and uses Grok Build shell actions
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "req-cmd-1",
              kind: "permission",
              title: "运行命令：/bin/zsh -lc 'pnpm add hono'",
              decisions: ["accept", "acceptAlways", "decline"],
              toolCall: {
                toolCallId: "tc-cmd-approve",
                title: "pnpm add hono",
                kind: "execute",
                toolData: {
                  command: "/bin/zsh -lc 'pnpm add hono'",
                  cwd: "/tmp/demo",
                },
              },
            },
          ],
        },
      }),
    );
  });

  await expect(approvalCard).toHaveAttribute("data-approval-kind", "shell");
  await expect(approvalCard).toContainText("pnpm add hono");
  await expect(approvalCard).not.toContainText("/bin/zsh -lc");
  await expect(approvalCard.getByRole("button", { name: "跳过" })).toBeVisible();
  await expect(approvalCard.getByRole("button", { name: /始终运行 pnpm/ })).toBeVisible();
  await approvalCard.getByRole("button", { name: /^运行/ }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "answer",
      requestId: "req-cmd-1",
      decision: "accept",
    });

  // 3. Elicitation with options + freeform text, and offline disables actions
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "req-ask-1",
              kind: "elicitation",
              title: "选择日志级别",
              choices: [],
              questions: [
                {
                  id: "q1",
                  question: "选择日志级别",
                  options: [
                    { label: "info", description: "标准输出" },
                    { label: "debug", description: "详细调试" },
                  ],
                },
              ],
            },
          ],
        },
      }),
    );
  });

  const askCard = page.locator("[data-pending-question='current']");
  await expect(askCard).toBeVisible();
  await askCard.getByRole("button", { name: /debug/ }).click();
  await askCard.getByLabel("回答").fill("同时写入文件");
  await askCard.getByRole("button", { name: /^提交/ }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "answer",
      requestId: "req-ask-1",
      decision: "accept",
      selectedOptionId: "debug",
      text: "同时写入文件",
    });

  // Offline disables pending actions cleanly
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("m2-update", { detail: { connected: false } }));
  });
  await expect(askCard).toContainText("连接已断开");

  // 4. Stop running task -> marks running tool aborted, preserves partial output, session remains open for follow-up!
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          connected: true,
          requests: [],
          turnActive: false,
          stopTarget: undefined,
          rows: [
            { id: "u1", kind: "user", text: "修改 demo.ts 并运行测试", timestamp: 1000 },
            {
              id: "t1:tool:c1",
              kind: "step",
              toolCallId: "c1",
              toolKind: "execute",
              toolTitle: "pnpm test",
              toolStatus: "aborted",
              status: "failed",
              text: "已取消 · pnpm test",
              startedAtMs: 1400,
              completedAtMs: 2000,
              toolData: { command: "pnpm test", output: "Running 2 tests...\n" },
            },
            {
              id: "ev-stop",
              kind: "step",
              eventKind: "turn_cancelled",
              text: "本次执行已停止",
              timestamp: 2000,
            },
          ],
        },
      }),
    );
  });

  await expect(page.getByText("已主动停止生成，保留已输出内容")).toBeVisible();
  await expect(page.locator("[data-step-status='aborted']")).toContainText("已中止");
  const input = page.getByRole("textbox", { name: "消息" });
  await expect(input).toBeEditable();
  await input.fill("继续排查刚才失败的用例");
  await input.press("Enter");
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "prompt", sessionId: "s1", prompt: "继续排查刚才失败的用例" });
});

test("实时桌面默认跟随系统深浅外观切换", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: () => () => {},
        local: async () => ({
          revision: 1,
          targetKey: "local",
          connected: true,
          projectId: "p",
          projects: [{ id: "p", name: "工作区", path: "/example" }],
          rows: [],
          detail: "ready",
          pending: false,
          harnesses: [],
        }),
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator("html")).toHaveAttribute("data-theme-mode", "system");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("侧边栏工作中独立分组、已完成底部默认收起向上展开、原地完成不切页不闪烁且重复点击当前会话无刷新", async ({
  page,
}) => {
  const calls: Record<string, unknown>[] = [];
  await page.exposeFunction("recordSessionFlow", (intent: Record<string, unknown>) => {
    calls.push(intent);
  });

  await page.addInitScript(() => {
    let listener: ((v: unknown) => void) | undefined;
    const settledMap: Record<string, boolean> = { s1: false, s2: false, s3: false };
    let revision = 0;
    const buildView = () => ({
      revision: ++revision,
      targetKey: "local",
      connected: true,
      machineId: "m1",
      projectId: "p1",
      sessionId: "s1",
      projects: [{ id: "p1", name: "Koto", path: "/tmp/koto" }],
      session: { title: "当前会话", cwd: "/tmp/koto", branch: "main" },
      strategy: {
        harnessId: "codex",
        model: "gpt-5.4",
        runtimeMode: "approval",
        levels: [],
        settled: Boolean(settledMap.s1),
      },
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "Koto", path: "/tmp/koto" }],
          },
        ],
        items: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/tmp/koto",
            sessionId: "s1",
            title: "当前会话",
            tool: "Codex",
            path: "/tmp/koto",
            branch: "main",
            attention: false,
            running: false,
            settled: Boolean(settledMap.s1),
            updatedAt: Date.now(),
          },
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/tmp/koto",
            sessionId: "s2",
            title: "次要会话",
            tool: "Codex",
            path: "/tmp/koto",
            branch: "main",
            attention: false,
            running: false,
            settled: Boolean(settledMap.s2),
            updatedAt: Date.now() - 60_000,
          },
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/tmp/koto",
            sessionId: "s3",
            title: "后台运行中会话",
            tool: "Codex",
            path: "/tmp/koto",
            branch: "main",
            attention: false,
            running: true,
            settled: false,
            updatedAt: Date.now() - 10_000,
          },
        ],
      },
      rows: [],
      detail: "ready",
      pending: false,
      harnesses: [{ id: "codex", models: [{ id: "gpt-5.4", name: "GPT-5.4", levels: [] }] }],
    });

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: (fn: (v: unknown) => void) => {
          listener = fn;
          return () => {};
        },
        local: async (intent: Record<string, unknown>) => {
          (window as unknown as { recordSessionFlow: (v: unknown) => void }).recordSessionFlow(
            intent,
          );
          if (intent.kind === "settleSession" && typeof intent.sessionId === "string") {
            settledMap[intent.sessionId] = true;
          }
          if (intent.kind === "reopenSession" && typeof intent.sessionId === "string") {
            settledMap[intent.sessionId] = false;
          }
          const next = buildView();
          listener?.(next);
          return next;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Running session sits in its own "工作中" group inside the bottom dock
  const workingGroup = page.locator("section[data-session-group='工作中']");
  await expect(workingGroup.locator(".sessionRow[data-session-id='s3']")).toBeVisible();

  // 2. Clicking the already-selected active session (s1) is a strict no-op (no openProject!)
  const activeGroup = page.locator("section[data-session-group='进行中']");
  const s1Btn = activeGroup.locator(".sessionRow[data-session-id='s1'] .session");
  await expect(s1Btn).toHaveAttribute("aria-current", "true");
  const countBeforeReclick = calls.length;
  await s1Btn.click();
  await page.waitForTimeout(150);
  expect(calls.length).toBe(countBeforeReclick);

  // 3. Settling inactive session s2 while viewing s1 sends ONLY settleSession (no openProject!)
  //    and suppresses hover until the pointer actually moves
  const s2Row = activeGroup.locator(".sessionRow[data-session-id='s2']");
  await s2Row.hover();
  const settleBtn = s2Row.getByRole("button", { name: "标记为已完成 次要会话" });
  await expect(settleBtn).toBeVisible();
  await settleBtn.click();

  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "settleSession", projectId: "p1", sessionId: "s2" });
  expect(calls.some((c) => c.kind === "openProject")).toBe(false);
  await expect(page.locator(".historyContainer")).toHaveAttribute("data-suppress-hover", "true");

  // 4. "已完成" group defaults collapsed at the bottom; clicking expands upward and supports reopen
  const settledGroup = page.locator("section[data-session-group='已完成']");
  const settledToggle = settledGroup.locator(".historyDockToggle");
  await expect(settledToggle).toHaveAttribute("aria-expanded", "false");
  await expect(settledGroup.locator(".sessionRow[data-session-id='s2']")).toHaveCount(0);

  await settledToggle.click();
  await expect(settledToggle).toHaveAttribute("aria-expanded", "true");
  const settledS2Row = settledGroup.locator(".sessionRow[data-session-id='s2']");
  await expect(settledS2Row).toBeVisible();

  // Moving pointer clears hover suppression so reopen icon reveals cleanly on hover
  await page.mouse.move(10, 10);
  await settledS2Row.hover();
  const reopenBtn = settledS2Row.getByRole("button", { name: "重新打开 次要会话" });
  await expect(reopenBtn).toBeVisible();
  await reopenBtn.click();

  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "reopenSession", projectId: "p1", sessionId: "s2" });
  await expect(activeGroup.locator(".sessionRow[data-session-id='s2']")).toBeVisible();
});

test("侧栏稳定排序、hover 切换不闪时间、当前会话完成后自动离开工作中分组", async ({ page }) => {
  await page.addInitScript(() => {
    let listener: ((v: unknown) => void) | undefined;
    let rev = 1;
    let activeId = "s1";
    let turnActive = true;
    const settledMap: Record<string, boolean> = { s1: false, s2: false, s3: false };
    // Intentionally return unsorted items (older s2 before newer s1) to verify deterministic sort
    const buildView = () => ({
      revision: rev++,
      targetKey: "local",
      connected: true,
      machineId: "m1",
      projectId: "p1",
      projects: [{ id: "p1", name: "workspace", path: "/repo" }],
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "workspace", path: "/repo" }],
          },
        ],
        items: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo",
            path: "/repo",
            sessionId: "s2",
            title: "旧会话",
            tool: "Codex",
            running: false,
            settled: Boolean(settledMap.s2),
            attention: false,
            updatedAt: "2026-12-17T09:00:00Z",
          },
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo",
            path: "/repo",
            sessionId: "s3",
            title: "新会话",
            tool: "Codex",
            running: false,
            settled: false,
            attention: false,
            updatedAt: "2026-12-17T11:00:00Z",
          },
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo",
            path: "/repo",
            sessionId: "s1",
            title: "生成中会话",
            tool: "Codex",
            // Intentionally keep stale row.running=true to ensure live view.turnActive=false wins
            running: true,
            settled: false,
            attention: false,
            updatedAt: "2026-12-17T12:00:00Z",
          },
        ],
      },
      sessionId: activeId,
      session: { title: activeId === "s1" ? "生成中会话" : "旧会话", cwd: "/repo" },
      strategy: {
        harnessId: "codex",
        model: "gpt-5.4",
        levels: [],
        runtimeMode: "approval-required",
        settled: Boolean(settledMap[activeId]),
      },
      rows: [],
      detail: "ready",
      pending: false,
      turnActive,
      harnesses: [{ id: "codex", models: [{ id: "gpt-5.4", name: "GPT-5.4", levels: [] }] }],
    });

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      finishActiveTurn: () => {
        turnActive = false;
        listener?.(buildView());
      },
      koto: {
        listen: (fn: (v: unknown) => void) => {
          listener = fn;
          return () => {};
        },
        local: async (intent: Record<string, unknown>) => {
          if (intent.kind === "openProject" && typeof intent.sessionId === "string") {
            await new Promise((r) => setTimeout(r, 120));
            activeId = intent.sessionId;
          }
          if (intent.kind === "settleSession" && typeof intent.sessionId === "string") {
            settledMap[intent.sessionId] = true;
          }
          const next = buildView();
          listener?.(next);
          return next;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Active running session starts in "工作中" with elapsed timer (no blue dot)
  const workingGroup = page.locator("section[data-session-group='工作中']");
  const activeGroup = page.locator("section[data-session-group='进行中']");
  const s1WorkingRow = workingGroup.locator(".sessionRow[data-session-id='s1']");
  await expect(s1WorkingRow).toBeVisible();
  await expect(s1WorkingRow.locator(".sessionWorkingTime")).toContainText("工作中");
  await expect(s1WorkingRow.locator(".sessionRunningDot")).toHaveCount(0);
  // Collapsing "工作中" still keeps the active selected working session exposed outside
  const workingToggle = workingGroup.locator(".historyDockToggle");
  await workingToggle.click();
  await expect(workingToggle).toHaveAttribute("aria-expanded", "false");
  await expect(s1WorkingRow).toBeVisible();

  // 2. Active group is deterministically sorted by updatedAt desc (s3 before s2 despite unsorted input)
  await expect(activeGroup.locator(".sessionRow")).toHaveCount(2);
  await expect(activeGroup.locator(".sessionRow").nth(0)).toHaveAttribute("data-session-id", "s3");
  await expect(activeGroup.locator(".sessionRow").nth(1)).toHaveAttribute("data-session-id", "s2");
  // 3. No horizontal divider line above .historyDock
  const dockBorderTop = await page
    .locator(".historyDock")
    .evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(dockBorderTop).toBe("0px");

  // 4. When active turn finishes, s1 immediately leaves "工作中" into "进行中" without clicking anything
  await page.evaluate(() =>
    (window as unknown as { finishActiveTurn: () => void }).finishActiveTurn(),
  );
  await expect(workingGroup).toHaveCount(0);
  await expect(activeGroup.locator(".sessionRow").nth(0)).toHaveAttribute("data-session-id", "s1");

  // 5. Hovering s2 and clicking it to switch must NOT flash .sessionTime visible during openProject busy window
  const s2Row = activeGroup.locator(".sessionRow[data-session-id='s2']");
  await s2Row.hover();
  const s2Action = s2Row.locator(".sessionStatusAction");
  const s2Time = s2Row.locator(".sessionTime");
  await expect(s2Action).toHaveCSS("opacity", "1");
  await expect(s2Time).toHaveCSS("opacity", "0");

  const sampled = page.evaluate(async () => {
    const timeEl = document.querySelector(".sessionRow[data-session-id='s2'] .sessionTime");
    const samples: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 240) {
      await new Promise(requestAnimationFrame);
      if (timeEl) samples.push(Number(getComputedStyle(timeEl).opacity));
    }
    return samples;
  });
  await s2Row.locator(".session").click();
  const opacities = await sampled;
  expect(opacities.length).toBeGreaterThan(2);
  expect(Math.max(...opacities)).toBeLessThan(0.1);

  // 6. Settling the currently active session (s2) exposes it beneath collapsed "已完成"
  await s2Action.click();
  const settledGroup = page.locator("section[data-session-group='已完成']");
  await expect(settledGroup.locator(".historyDockToggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(settledGroup.locator(".sessionRow[data-session-id='s2']")).toBeVisible();
});

test("后台运行完成显示绿色已生成并在点击后已读，重新打开滑行期间侧栏不闪滚动条不缩窄", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    let listener: ((v: unknown) => void) | undefined;
    let rev = 1;
    let activeId = "s1";
    let bgRunning = true;
    const settledMap: Record<string, boolean> = { s1: false, s2: true, s3: false };
    const buildView = () => ({
      revision: rev++,
      targetKey: "local",
      connected: true,
      machineId: "m1",
      projectId: "p1",
      projects: [{ id: "p1", name: "workspace", path: "/repo" }],
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "workspace", path: "/repo" }],
          },
        ],
        items: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo",
            path: "/repo",
            sessionId: "s1",
            title: "当前会话",
            tool: "Codex",
            running: false,
            settled: Boolean(settledMap.s1),
            attention: false,
            updatedAt: "2026-12-17T12:00:00Z",
          },
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo",
            path: "/repo",
            sessionId: "s3",
            title: "后台生成会话",
            tool: "Codex",
            running: bgRunning,
            settled: Boolean(settledMap.s3),
            attention: false,
            updatedAt: "2026-12-17T11:30:00Z",
          },
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo",
            path: "/repo",
            sessionId: "s2",
            title: "历史已完成",
            tool: "Codex",
            running: false,
            settled: Boolean(settledMap.s2),
            attention: false,
            updatedAt: "2026-12-17T09:00:00Z",
          },
        ],
      },
      sessionId: activeId,
      session: { title: activeId === "s3" ? "后台生成会话" : "当前会话", cwd: "/repo" },
      strategy: {
        harnessId: "codex",
        model: "gpt-5.4",
        levels: [],
        runtimeMode: "approval-required",
        settled: Boolean(settledMap[activeId]),
      },
      rows: [],
      detail: "ready",
      pending: false,
      turnActive: false,
      harnesses: [{ id: "codex", models: [{ id: "gpt-5.4", name: "GPT-5.4", levels: [] }] }],
    });

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      finishBackgroundTurn: () => {
        bgRunning = false;
        listener?.(buildView());
      },
      koto: {
        listen: (fn: (v: unknown) => void) => {
          listener = fn;
          return () => {};
        },
        local: async (intent: Record<string, unknown>) => {
          if (intent.kind === "openProject" && typeof intent.sessionId === "string") {
            activeId = intent.sessionId;
          }
          if (intent.kind === "reopenSession" && typeof intent.sessionId === "string") {
            settledMap[intent.sessionId] = false;
          }
          const next = buildView();
          listener?.(next);
          return next;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  const workingGroup = page.locator("section[data-session-group='工作中']");
  const activeGroup = page.locator("section[data-session-group='进行中']");
  await expect(workingGroup.locator(".sessionRow[data-session-id='s3']")).toBeVisible();

  // 1. Background session finishes -> returns to "进行中" with green unread "已生成"
  await page.evaluate(() =>
    (window as unknown as { finishBackgroundTurn: () => void }).finishBackgroundTurn(),
  );
  const s3Row = activeGroup.locator(".sessionRow[data-session-id='s3']");
  await expect(s3Row).toBeVisible();
  await expect(s3Row).toHaveAttribute("data-unread-completed", "true");
  await expect(s3Row.locator(".sessionCompletedUnread")).toHaveText("已生成");

  // 2. Clicking the unread completed session marks it read and restores its timestamp
  await s3Row.locator(".session").click();
  await expect(s3Row).not.toHaveAttribute("data-unread-completed", "true");
  await expect(s3Row.locator(".sessionCompletedUnread")).toHaveCount(0);
  await expect(s3Row.locator(".sessionTime")).not.toHaveText("已生成");

  // 3. Reopening a settled session must NOT transiently spawn a scrollbar or narrow .history width
  const settledGroup = page.locator("section[data-session-group='已完成']");
  await settledGroup.locator(".historyDockToggle").click();
  const s2SettledRow = settledGroup.locator(".sessionRow[data-session-id='s2']");
  await expect(s2SettledRow).toBeVisible();

  const initialHistoryWidth = await page.locator("nav .history").evaluate((el) => el.clientWidth);
  await s2SettledRow.hover();
  const reopenBtn = s2SettledRow.getByRole("button", { name: "重新打开 历史已完成" });
  const widthSamples = page.evaluate(async () => {
    const history = document.querySelector("nav .history");
    const widths: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 320) {
      await new Promise(requestAnimationFrame);
      if (history) widths.push(history.clientWidth);
    }
    return widths;
  });
  await reopenBtn.click();
  const widths = await widthSamples;
  expect(widths.length).toBeGreaterThan(3);
  expect(Math.min(...widths)).toBe(initialHistoryWidth);
  expect(Math.max(...widths)).toBe(initialHistoryWidth);
  await expect(activeGroup.locator(".sessionRow[data-session-id='s2']")).toBeVisible();
});
