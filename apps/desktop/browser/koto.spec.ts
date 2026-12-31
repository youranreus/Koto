import { expect, type Locator, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { Intent, View } from "../src/access.ts";
import type { TerminalFrame } from "../src/terminal-access.ts";
import { view as workspaceView } from "./workspace.fixture.ts";

async function expectMenuInsets(row: Locator, selector = ".settingsSelectMenu") {
  await expect(row).toBeVisible();
  await expect
    .poll(() =>
      row.evaluate((element, container) => {
        const rect = element.getBoundingClientRect();
        const menu = element.closest(container)?.getBoundingClientRect();
        return menu && [Math.round(rect.left - menu.left), Math.round(menu.right - rect.right)];
      }, selector),
    )
    .toEqual([4, 4]);
}

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());
test("启动等待时跟随系统，手动指定主题优先", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: () => () => {},
        local: () => new Promise(() => {}),
        readStatus: () => new Promise(() => {}),
      },
    });
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".desktopBootScreen")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.evaluate(() =>
    localStorage.setItem("koto.desktop.prefs.v1", JSON.stringify({ theme: "深色" })),
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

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
      machines: [
        { machineId: "local", name: "本机", local: true, connected: true },
        { machineId: "remote", name: "工作室", local: false, connected: false, presence: "online" },
      ],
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
        async complete() {
          return Array.from({ length: 20 }, (_, index) => ({
            kind: "skill",
            label: `Draft Skill ${index}`,
            token: `$draft-skill-${index}`,
            scope: "project",
          }));
        },
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 0 };
        },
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
              remote: machine.machineId !== "local",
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
  await expect(page.locator("nav .mind")).toHaveCount(0);
  await expect(page.locator("nav footer")).toContainText("2 台设备在线");
  await expect(page.locator(".navTools [aria-label=搜索会话]")).toBeEnabled();
  await expect(page.locator(".chatBar .actions")).toHaveCount(0);
  await expect(page.locator(".composerPlusBtn")).toBeEnabled();
  await expect(page.locator(".composerExpandedStack")).toBeVisible();
  await input.fill("/draft");
  const candidates = page.getByRole("listbox", { name: "补全" });
  await expect(candidates).toHaveAttribute("data-placement", "top");
  await expectMenuInsets(candidates.getByRole("option").first(), '[role="listbox"]');
  expect(await candidates.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const menuBounds = await candidates.boundingBox();
  const draftBounds = await input.boundingBox();
  expect(
    menuBounds && draftBounds && menuBounds.y + menuBounds.height <= draftBounds.y,
  ).toBeTruthy();
  await input.fill("保留草稿");
  const controlLabels = await page
    .locator(".draftControls > *")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  expect(controlLabels.slice(0, 3)).toEqual(["选择设备", "选择项目", "切换分支，当前为main"]);
  await page.getByLabel("选择设备").click();
  await page.getByRole("menuitem", { name: "工作室" }).click();
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/studio/example");
  await expect(page.locator("[data-branch-loading='true']")).toContainText("加载分支中…");
  await page.getByLabel("选择项目").click();
  await expect(page.getByRole("menu")).not.toContainText("/studio/");
  await expect(page.getByRole("menu")).not.toContainText("工作区");
  await expect(page.getByRole("menuitem", { name: "添加项目文件夹" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: /笔记/ }).click();
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/studio/notes");
  await expect(input).toHaveText("保留草稿");
  expect(calls.filter((i) => i.kind === "startSession").at(-1)).toMatchObject({
    machineId: "remote",
    projectId: "r",
    projectPath: "/studio/notes",
  });
  await page.getByLabel("选择设备").click();
  await page.getByRole("menuitem", { name: "本机" }).click();
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/test/example");
  expect(calls.some((i) => i.kind === "send")).toBe(false);
  await expect(page.locator(".composer").getByText("完全访问")).toHaveCount(0);
  await page.getByLabel("选择项目").click();
  await expect(page.getByRole("menuitem", { name: "添加项目文件夹" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("[data-branch-picker='true']").click();
  const branchMenu = page.locator("[data-branch-menu='true']");
  await expect(branchMenu).toBeVisible();
  await expect(branchMenu.getByRole("button", { name: "创建分支" })).toBeVisible();
  await branchMenu.getByLabel("搜索分支").fill("feat");
  await branchMenu.getByRole("option", { name: "feature" }).click();
  await expect(page.locator("[data-branch-picker='true']")).toContainText("feature");
  expect(calls.some((i) => i.kind === "checkoutBranch")).toBe(false);
  await page.getByLabel("设置", { exact: true }).click();
  await page.locator("#settings-执行权限").click();
  await expect(page.getByLabel("新会话默认权限")).toContainText("完全访问");
  await page.keyboard.press("Escape");
  await page.getByLabel("选择模型与思考深度").click();
  await page.getByRole("menuitem", { name: /模型/ }).hover();
  const modelSearch = page.getByPlaceholder("搜索模型");
  await expect(modelSearch).toBeVisible();
  await expect(modelSearch).not.toBeFocused();
  await page.keyboard.press("Escape");
  const modelItem = page.getByRole("menuitem", { name: /模型/ });
  await expect(modelItem).toBeFocused();
  await modelItem.press("ArrowRight");
  await expect(modelSearch).toBeFocused();
  await modelSearch.fill("测试");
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
  const failure = page.getByRole("region", { name: "通知提示" }).getByRole("alert");
  await expect(failure).toHaveText("发送失败");
  await failure.getByRole("button", { name: "关闭提示" }).click();
  await expect(page.getByText("发送失败")).toHaveCount(0);
  await input.focus();
  await expect(input).toHaveText("口令");
  await input.press("Enter");
  await expect(page.locator(".composerFooter")).toBeVisible();
  const footerHeight = await page.locator(".composerFooter").evaluate((el) => el.clientHeight);
  await page.getByRole("button", { name: "重新加载" }).click();
  await expect(page.locator(".richMarkdown strong")).toContainText("收到");
  await expect(page.locator(".richMarkdown")).toContainText("let a = 1");
  expect(calls.filter((i) => i.kind === "draft").at(-1)).toMatchObject({
    runtimeMode: "full-access",
    thinkingLevel: "high",
    createWorktree: { branch: "feature", createBranch: false },
  });
  await expect(page.getByLabel("上下文用量 18%")).toBeVisible();
  expect(await page.locator(".composerFooter").evaluate((el) => el.clientHeight)).toBe(
    footerHeight,
  );
  await expect(page.locator(".composerFooter")).not.toContainText("/test/example");
  await expect(page.locator(".composerFooter")).not.toContainText("完全访问");
  await page.locator(".branchPicker").click();
  await page.locator("[data-branch-menu='true']").getByRole("option", { name: "feature" }).click();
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
  await expect(page.locator("[data-stop-button]")).toHaveCount(0);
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
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "strategy", sessionId: "s", model: "new" });
  const input = page.getByRole("textbox", { name: "消息" });
  // Typing "/" immediately after text must NOT open the completion popup.
  await input.fill("aaa");
  await page.keyboard.insertText("/");
  await expect(page.getByRole("option")).toHaveCount(0);
  await input.fill("你好");
  await page.keyboard.insertText("/");
  await expect(page.getByRole("option")).toHaveCount(0);

  // Only built-in commands appear alongside skills.
  await input.fill("aaa ");
  await page.keyboard.insertText("/");
  await expect(page.getByRole("option", { name: /\/model/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /help/ })).toHaveCount(0);
  const option = page.getByRole("option", { name: /Ask Matt/ });
  await expect(option).toContainText("项目");
  await expectMenuInsets(option, '[role="listbox"]');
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
  await expect(input).toHaveText("aaa XAsk Matt");
  await input.press("ArrowRight");
  await expect(endChip).toHaveAttribute("data-selected", "true");
  await input.press("Backspace");
  await expect(input).toHaveText("aaa X");
  await input.fill("前后");
  await input.press("ArrowLeft");
  await page.keyboard.insertText("@");
  await expect(page.getByRole("option")).toHaveCount(2);
  await input.press("ArrowDown");
  await expect(page.locator("[role=option][aria-selected=true]")).toContainText("b.ts");
  await input.press("Enter");
  await expect(input.locator("[data-chip]")).toHaveAttribute("data-chip", "b.ts");
  await page.keyboard.insertText("$");
  await expect(page.getByRole("option")).toHaveCount(1);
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
  await expect(page.getByRole("button", { name: "立即补充", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeEnabled();
  await input.press("Enter");
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "prompt",
      sessionId: "s",
      deliveryMode: "steer",
      prompt: "前[b.ts](src/b.ts) $ask-matt 后",
    });
  await expect(page.getByText("引导", { exact: true })).toBeVisible();
  await expect(
    page.locator(".userBubble").getByRole("button", { name: "b.ts", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".userBubble [data-mention-kind=skill]")).toHaveText("Ask Matt");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("turn-finished"));
  });
  expect(calls.filter((intent) => intent.kind === "strategy")).toHaveLength(1);
  await expect(page.getByLabel("选择模型与思考深度")).not.toContainText("下轮生效");
  await input.fill("@missing");
  await expect(page.getByText("未找到文件")).toBeVisible();
  await input.press("Escape");
  await expect(page.getByText("未找到文件")).toHaveCount(0);
  await input.fill("/rev");
  await expect(page.getByText("未找到命令或技能")).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(0);
  expect(calls.filter((intent) => intent.kind === "prompt")).toHaveLength(1);
});

async function openAttachmentComposer(
  page: Page,
  group: "local" | "remote" | "delayed" | null = null,
) {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript((group) => {
    let cancelled = false;
    let publish: (v: View) => void;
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
    const saved = sessionStorage.getItem("pastedDraft");
    if (saved) {
      view.composer = JSON.parse(saved);
      view.attachmentUploads = { attachment: "ready" };
    }
    Object.assign(window, {
      setUploadState(state: "uploading" | "failed" | "ready") {
        view.attachmentUploads = { attachment: state };
        publish({ ...view, revision: ++view.revision });
      },
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        complete: async () => [
          { kind: "skill", label: "review", token: "$review", displayName: "Code Review" },
        ],
        listen(fn: typeof publish) {
          publish = fn;
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          if (intent.kind === "draft" && view.composer?.attachments?.[0]?.filename === "shot.png") {
            sessionStorage.setItem(
              "pastedDraft",
              JSON.stringify({ ...view.composer, prompt: intent.prompt }),
            );
          }
          if (intent.kind === "pasteAttachment" && group === "delayed") {
            await new Promise((resolve) => setTimeout(resolve, 300));
            const prev = view.composer?.attachments ?? [];
            view.composer = {
              projectId: "p",
              sessionId: "s",
              prompt: "",
              attachments: [
                ...prev,
                { id: "img" + prev.length, filename: "shot.png", sizeBytes: 12 },
              ],
            };
          } else if (intent.kind === "pasteAttachment") {
            view.composer = {
              projectId: "p",
              sessionId: "s",
              prompt: group === "local" ? "[shot.png](/tmp/shot.png) [two.png](/tmp/two.png) " : "",
              attachments: (group ? ["shot.png", "two.png"] : ["shot.png"]).map((filename, i) => ({
                id: i ? "second" : "attachment",
                filename,
                sizeBytes: 12,
                ...(group === "local" ? { inlineToken: `[${filename}](/tmp/${filename})` } : {}),
              })),
            };
            view.attachmentUploads = { attachment: "uploading" };
          } else if (intent.kind === "attachFile") {
            if (!cancelled) cancelled = true;
            else
              view.composer = {
                projectId: "p",
                sessionId: "s",
                prompt: "",
                attachments: [{ id: "attachment", filename: "说明.md", sizeBytes: 12 }],
              };
          } else if (intent.kind === "retryAttachment") {
            view.attachmentUploads = { attachment: "uploading" };
          } else if (intent.kind === "removeAttachment") {
            view.composer = undefined;
          } else if (intent.kind === "prompt") {
            const filename = view.composer?.attachments?.[0]?.filename ?? "说明.md";
            view.composer = undefined;
            view.rows = [
              ...view.rows,
              {
                id: `u-${view.revision + 1}`,
                kind: "user",
                text: [intent.prompt, ...(intent.attachmentIds?.length ? [filename] : [])]
                  .filter(Boolean)
                  .join("\n"),
                body: intent.prompt,
                ...(intent.attachmentIds?.length
                  ? { attachments: [{ id: "attachment", filename }] }
                  : {}),
              },
            ];
          }
          if (intent.kind === "prompt" && sessionStorage.getItem("pastedDraft")) {
            await new Promise<void>((resolve) => Object.assign(window, { publishPrompt: resolve }));
            publish({ ...view, pending: true, revision: ++view.revision });
            await new Promise<void>((resolve) => Object.assign(window, { confirmPrompt: resolve }));
          }
          return { ...view, revision: ++view.revision };
        },
      },
    });
  }, group);
  await page.goto(`${server.url}/app?desktop=koto`);
  return calls;
}

for (const group of ["local", "remote"] as const)
  test(`成组粘贴 ${group} 图片保留技能和光标`, async ({ page }) => {
    const calls = await openAttachmentComposer(page, group);
    const input = page.getByRole("textbox", { name: "消息" });
    await input.click();
    await page.keyboard.insertText("$rev");
    await page.getByRole("option", { name: /Code Review/ }).click();
    await page.keyboard.insertText("左替换尾");
    await input.press("ArrowLeft");
    await input.press("Shift+ArrowLeft");
    await input.press("Shift+ArrowLeft");
    await input.evaluate((node) => {
      const data = new DataTransfer();
      data.items.add(new File(["png"], "shot.png", { type: "image/png" }));
      data.items.add(new File(["png"], "two.png", { type: "image/png" }));
      node.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(input.locator('[data-chip="shot.png"]')).toBeVisible();
    await expect(input.locator('[data-chip="Code Review"]')).toBeVisible();
    await page.keyboard.insertText("右 $PATH /model");
    await input.press("Enter");
    await expect(page.getByRole("option", { selected: true })).toContainText("测试模型");
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await expect(input.locator('[data-chip="shot.png"]')).toBeVisible();
    expect(calls.some((i) => i.kind === "removeAttachment" || i.kind === "prompt")).toBe(false);
    const tokens =
      group === "local"
        ? "[shot.png](/tmp/shot.png)[two.png](/tmp/two.png)"
        : "[shot.png](#att-attachment)[two.png](#att-second)";
    await expect
      .poll(() => calls.filter((i) => i.kind === "draft").at(-1))
      .toMatchObject({ prompt: `$review 左${tokens}右 $PATH 尾` });
    if (group === "local") {
      await page.evaluate(() =>
        (window as unknown as { setUploadState(s: string): void }).setUploadState("ready"),
      );
      await input.press("Enter");
      await expect
        .poll(() => calls.find((i) => i.kind === "prompt"))
        .toMatchObject({
          prompt:
            '$review 左[shot.png](#att-attachment "path:/tmp/shot.png")[two.png](#att-second "path:/tmp/two.png")右 $PATH 尾',
        });
    }
  });

test("技能后在文字中间粘贴图片，上传和失焦后保留标签和插入点", async ({ page }) => {
  const calls = await openAttachmentComposer(page);
  const input = page.getByRole("textbox", { name: "消息" });
  await input.click();
  await page.keyboard.insertText("$rev");
  await page.getByRole("option", { name: /Code Review/ }).click();
  await page.keyboard.insertText("左尾");
  await input.press("ArrowLeft");
  await input.evaluate((node) => {
    const data = new DataTransfer();
    data.items.add(new File(["png"], "shot.png", { type: "image/png" }));
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(input.locator('[data-chip="shot.png"]')).toBeVisible();
  await expect(input.locator('[data-chip="Code Review"]')).toBeVisible();
  await page.keyboard.insertText("右 $PATH ");
  await input.blur();
  await page.evaluate(() =>
    (window as unknown as { setUploadState(s: string): void }).setUploadState("ready"),
  );
  await input.focus();
  await expect(input.locator("[data-mention-kind=skill]")).toHaveCount(1);
  await expect
    .poll(() => calls.filter((i) => i.kind === "draft").at(-1))
    .toMatchObject({ prompt: "$review 左[shot.png](#att-attachment)右 $PATH 尾" });
  await page.reload();
  await expect(input.locator("[data-chip]")).toHaveText(["Code Review", "shot.png"]);
  await input.focus();
  await input.press("Enter");
  await expect
    .poll(() => calls.find((i) => i.kind === "prompt"))
    .toMatchObject({ prompt: "$review 左[shot.png](#att-attachment)右 $PATH 尾" });
  await expect(page.locator(".userBubble")).toContainText(/Code Review 左shot.png右 \$PATH 尾/);
  await expect(input).toHaveText("", { timeout: 1000 });
  await page.evaluate(() => (window as unknown as { publishPrompt(): void }).publishPrompt());
  await expect(page.locator(".userBubble")).toHaveCount(1);
  await expect(input).toHaveText("");
  await expect(page.locator("[data-pending-receipt]")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { confirmPrompt(): void }).confirmPrompt());
  await expect(input).toBeEditable();
  await expect(input).toHaveText("");
});

test("附件上传失败和重试期间禁止发送，就绪后等待手动发送", async ({ page }) => {
  const calls = await openAttachmentComposer(page);
  const input = page.getByRole("textbox", { name: "消息" });
  const add = page.getByRole("button", { name: "添加附件", exact: true });
  const send = page.getByRole("button", { name: "发送", exact: true });
  const prompts = () => calls.filter((intent) => intent.kind === "prompt");
  const change = (state: "uploading" | "failed" | "ready") =>
    page.evaluate(
      (s) =>
        (
          window as Window & typeof globalThis & { setUploadState(state: typeof s): void }
        ).setUploadState(s),
      state,
    );
  await input.fill("手动发送");
  await add.click(); // First picker invocation is cancelled.
  await add.click();
  await expect(input.locator('[data-chip="说明.md"]')).toBeVisible();
  await change("uploading");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await change("failed");
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await page.getByRole("button", { name: "重试上传 说明.md" }).click();
  await expect(page.getByText("正在上传 1 个附件")).toBeVisible();
  await expect(send).toBeDisabled();
  await input.press("Enter");
  await change("ready");
  await expect(send).toBeEnabled();
  expect(prompts()).toHaveLength(0);
  await send.click();
  await expect
    .poll(prompts)
    .toMatchObject([
      { prompt: "手动发送 [说明.md](#att-attachment)", attachmentIds: ["attachment"] },
    ]);
});

test("加号调用原生选取，取消不改输入，支持移除和单独发送附件", async ({ page }) => {
  const calls = await openAttachmentComposer(page);
  const input = page.getByRole("textbox", { name: "消息" });
  const add = page.getByRole("button", { name: "添加附件", exact: true });
  const inlineChip = input.locator('[data-chip="说明.md"]');
  await input.fill("保留");
  await add.click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "attachFile", targetKey: "local", projectId: "p", sessionId: "s" });
  await expect(input).toHaveText("保留");
  await expect(inlineChip).toHaveCount(0);
  await add.click();
  await expect(page.locator("[data-composer-attachments='true']")).toHaveCount(0);
  await expect(inlineChip).toBeVisible();
  await expect(inlineChip).toHaveAttribute("data-mention-kind", "file");
  // Deleting the inline file chip via Backspace triggers removeAttachment
  await input.press("Backspace");
  await input.press("Backspace");
  await expect
    .poll(() => calls.find((i) => i.kind === "removeAttachment"))
    .toMatchObject({ kind: "removeAttachment", attachmentId: "attachment" });
  await expect(inlineChip).toHaveCount(0);
  await input.fill("附带说明");
  await add.click();
  await expect(inlineChip).toBeVisible();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "prompt",
      sessionId: "s",
      prompt: "附带说明 [说明.md](#att-attachment)",
      attachmentIds: ["attachment"],
    });
  await expect(inlineChip).toHaveCount(0);
  await expect(input).toHaveText("");
  const lastBubble = page.locator(".userBubble").last();
  await expect(lastBubble.locator(".inlineMentionTag", { hasText: "说明.md" })).toBeVisible();
  await expect(lastBubble).toContainText("附带说明");
  // Standalone attachment send (empty text)
  await add.click();
  await expect(inlineChip).toBeVisible();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "prompt",
      sessionId: "s",
      prompt: "[说明.md](#att-attachment)",
      attachmentIds: ["attachment"],
    });
  await expect(inlineChip).toHaveCount(0);
});

async function openCopyFixture(page: Page, kind: "assistant" | "user", text: string) {
  await page.addInitScript(
    (row) => {
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          copy: async (text: string, html?: string) => {
            if (Reflect.get(window, "denyCopy")) throw Error("denied");
            Object.assign(window, { pasted: { text, html } });
          },
          listen: () => () => {},
          local: async () => ({
            revision: 1,
            targetKey: "local",
            connected: true,
            projectId: "p",
            projects: [{ id: "p", name: "工作区", path: "/example" }],
            sessionId: "s",
            session: { title: "测试", cwd: "/example" },
            rows: [{ id: "u", ...row }],
            detail: "ready",
            pending: false,
            harnesses: [],
          }),
        },
      });
    },
    { kind, text },
  );
  await page.goto(`${server.url}/app?desktop=koto`);
}

test("表格同时复制制表符文本和安全 HTML，菜单失败时提示", async ({ page }) => {
  await openCopyFixture(page, "assistant", "| 名字 | 值 |\n| --- | --- |\n| A&B | 42 |");
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader").first()).toHaveCSS("border-left-width", "0px");
  await table.hover();
  await page.getByRole("button", { name: "复制表格" }).click();
  await expect(page.getByText("已复制", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "pasted"))).toEqual({
    text: "名字\t值\nA&B\t42",
    html: "<table><thead><tr><th>名字</th><th>值</th></tr></thead><tbody><tr><td>A&amp;B</td><td>42</td></tr></tbody></table>",
  });
  await page.evaluate(() => Object.assign(window, { denyCopy: true }));
  await table.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制 Markdown 原文" }).click();
  await expect(page.getByText("复制失败，请重试。")).toBeVisible();
});

test("复制等待写入确认，拒绝后显示错误并允许重试", async ({ page }) => {
  const raw = "**测试**\n\n```js\nconst x = 42;\n```";
  await openCopyFixture(page, "assistant", raw);
  await page.evaluate(() => {
    window.koto.copy = (text) =>
      new Promise<void>((resolve, reject) => {
        Object.assign(window, {
          rejectCopy: reject,
          acceptCopy: () => {
            Object.assign(window, { pasted: text });
            resolve();
          },
        });
      });
  });
  const copy = page.getByRole("button", { name: "复制本轮回复" });
  await page.locator(".codingReplyLane").filter({ has: copy }).hover();
  await copy.click();
  await expect(copy).toBeVisible();
  await page.evaluate(() => Reflect.get(window, "rejectCopy")());
  await expect(page.getByText("复制失败，请重试。")).toBeVisible();
  await copy.click();
  await page.evaluate(() => Reflect.get(window, "acceptCopy")());
  await expect(page.getByText("已复制", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "pasted"))).toBe(raw);
  await expect(copy).toBeVisible();
  await page.locator("pre").first().hover();
  await page.getByRole("button", { name: "复制代码" }).click();
  await page.evaluate(() => Reflect.get(window, "acceptCopy")());
  expect(await page.evaluate(() => Reflect.get(window, "pasted"))).toBe("const x = 42;");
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
          rows: [
            { id: "u", kind: "user", steered: true, text: "你好 [《羊脂球》读后感.md](book.md)" },
          ],
          detail: "ready",
          pending: false,
          harnesses: [],
        }),
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const bubble = page.locator(".userBubble");
  const file = bubble.getByRole("button", { name: "《羊脂球》读后感.md" });
  const copy = bubble.getByRole("button", { name: "复制用户消息" });
  const time = page.locator(".userMeta");
  await expect(time.locator(".steerBadge")).toHaveText("引导");
  await expect(time.locator("time")).toHaveCount(1);
  await expect(time).toHaveCSS("opacity", "0");
  await file.hover();
  await expect(time).toHaveCSS("opacity", "1");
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
  await page.mouse.move(0, 0);
  await expect(time).toHaveCSS("opacity", "0");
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

async function setUpSessionSwitch(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    const items = (location.hash === "#slow" ? ["a", "b", "c"] : ["a", "b"]).map((id) => ({
      machineId: location.hash === "#slow" && id === "b" ? "remote" : "local",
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
    let selectedC = false;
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
      rows:
        location.hash === "#reading"
          ? Array.from({ length: 40 }, (_, i) => ({
              kind: "user" as const,
              id: String(i),
              text: `记录 ${i}`,
            }))
          : [{ kind: "user", id: "a", text: "原会话内容" }],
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
          if (location.hash === "#burst" && intent.kind === "openProject") {
            if (intent.sessionId === "b") {
              const stale = { ...view, sessionId: "b", revision: ++view.revision };
              await new Promise<void>((resolve) => Object.assign(window, { finishOpen: resolve }));
              publish(stale);
              return stale;
            }
            return { ...view, revision: ++view.revision };
          }
          if (location.hash === "#reading" && intent.kind === "openProject") {
            return intent.sessionId === "a"
              ? { ...view, revision: ++view.revision }
              : {
                  ...view,
                  revision: ++view.revision,
                  sessionId: "b",
                  session: { title: "b", cwd: "/test" },
                  rows: [{ kind: "user", id: "b", text: "目标会话内容" }],
                };
          }
          if (location.hash === "#slow" && intent.kind === "loadSessions")
            return new Promise<View>(() => {});
          if (location.hash === "#slow" && intent.kind === "openProject") {
            if (intent.sessionId === "a") return { ...view, revision: ++view.revision };
            selectedC = intent.sessionId === "c";
            if (selectedC)
              return {
                ...view,
                revision: ++view.revision,
                sessionId: "c",
                session: { title: "c", cwd: "/test" },
                rows: [{ kind: "user", id: "c", text: "最后选择的会话" }],
              };
            const pending: View = {
              ...view,
              revision: ++view.revision,
              machineId: "remote",
              remote: true,
              targetKey: "remote",
              sessionId: "b",
              session: { title: "b", cwd: "/test" },
              detail: "loading",
              rows: [],
            };
            publish(pending);
            Object.assign(window, {
              disconnect: () =>
                publish({
                  ...pending,
                  revision: ++view.revision,
                  connected: false,
                  detail: "idle",
                }),
            });
            await new Promise<void>((resolve) => Object.assign(window, { finishOpen: resolve }));
            return selectedC
              ? {
                  ...pending,
                  revision: ++view.revision,
                  detail: "ready",
                  rows: [{ kind: "user", id: "b", text: "迟到的正文" }],
                }
              : { ...pending, error: "迟到的错误" };
          }
          if (intent.kind === "openProject" || intent.kind === "newSession") {
            publish({
              ...view,
              revision: ++view.revision,
              sessionId: undefined,
              rows: [],
              detail: "idle",
            });
            if (location.hash === "#cached" && intent.kind === "openProject") {
              publish({
                ...view,
                revision: ++view.revision,
                machineId: "local",
                sessionId: "b",
                session: { title: "b", cwd: "/test" },
                detail: "loading",
                rows: [{ kind: "user", id: "b", text: "缓存中的会话内容" }],
              });
              await new Promise<void>((resolve) => {
                Object.assign(window, { finishOpen: resolve });
              });
            } else await new Promise((resolve) => setTimeout(resolve, 100));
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
}

test("目标首帧之前回点原会话，迟到的推送和返回都不能抢回选中态", async ({ page }) => {
  await setUpSessionSwitch(page);
  await page.goto(`${server.url}/app?desktop=koto#burst`);
  const current = page.locator('nav .session[aria-current="true"]');
  const a = page.locator('[data-session-id="a"] .session');
  const b = page.locator('[data-session-id="b"] .session');
  await b.click();
  await expect(b).toHaveAttribute("aria-current", "true");
  await a.click();
  await page.evaluate(async () => {
    (window as unknown as { finishOpen(): void }).finishOpen();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(current).toHaveCount(1);
  await expect(a).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".scroll")).toHaveAttribute("data-reading-session", "a");
});

test("快速切回恢复阅读位置，离开超过五分钟后从最新消息打开", async ({ page }) => {
  await page.clock.install();
  await setUpSessionSwitch(page);
  await page.goto(`${server.url}/app?desktop=koto#reading`);
  const scroll = page.locator(".scroll");
  await expect(page.getByText("记录 39", { exact: true })).toBeVisible();
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
  await scroll.evaluate((el) => {
    el.scrollTop = 165;
  });
  const switchBack = async (delay: number) => {
    await page.locator('[data-session-id="b"] .session').click();
    await expect(page.getByText("目标会话内容")).toBeVisible();
    await page.clock.fastForward(delay);
    await page.locator('[data-session-id="a"] .session').click();
    await expect(page.getByText("记录 39", { exact: true })).toBeVisible();
  };
  await switchBack(60_000);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(165);
  await switchBack(310_000);
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollTop), { timeout: 1500 })
    .toBeGreaterThan(500);
});

test("搜索刷新未完成时仍能从 A 切到 B 再到 C，迟到的正文不会覆盖 C", async ({ page }) => {
  await setUpSessionSwitch(page);
  await page.goto(`${server.url}/app?desktop=koto#slow`);
  await expect(page.getByText("原会话内容")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator('[data-session-id="b"] .session').click({ timeout: 1500 });
  await expect(page.getByRole("status", { name: "正在加载会话" })).toBeVisible();
  await page.locator('[data-session-id="c"] .session').click();
  await expect(page.getByText("最后选择的会话")).toBeVisible();
  await page.evaluate(() => (window as unknown as { finishOpen(): void }).finishOpen());
  await expect(page.locator("strong[title=c]")).toBeVisible();
  await expect(page.getByText("迟到的正文")).toHaveCount(0);
});

test("跨设备正文未返回时立即切换并编辑，掉线后可切回且忽略迟到失败", async ({ page }) => {
  await setUpSessionSwitch(page);
  await page.goto(`${server.url}/app?desktop=koto#slow`);
  await expect(page.getByText("原会话内容")).toBeVisible();
  const response = await page.evaluate(async () => {
    const start = performance.now();
    document.querySelector<HTMLButtonElement>('[data-session-id="b"] .session')?.click();
    while (performance.now() - start < 500) {
      await new Promise(requestAnimationFrame);
      if (
        document.querySelector('[data-session-id="b"] [aria-current=true]') &&
        document.querySelector("strong[title=b]") &&
        document.querySelector(".composer [role=textbox][contenteditable=true]")
      )
        return performance.now() - start;
    }
    return 500;
  });
  console.log("切换耗时 ms", response);
  expect(response).toBeLessThanOrEqual(100);
  await expect(page.getByRole("status", { name: "正在加载会话" })).toBeVisible();
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("本地草稿");
  await page.evaluate(() => (window as unknown as { disconnect(): void }).disconnect());
  await expect(
    page.locator(".composerNotice").filter({ hasText: "暂时无法访问远程设备" }),
  ).toBeVisible();
  await expect(input).toBeEditable();
  await page.locator('[data-session-id="a"] .session').click();
  await expect(page.getByText("原会话内容")).toBeVisible();
  await page.evaluate(() => (window as unknown as { finishOpen(): void }).finishOpen());
  await expect(input).toBeEmpty();
  await expect(page.getByText("迟到的错误")).toHaveCount(0);
});

test("切换会话时先显示缓存，详情就绪后再替换", async ({ page }) => {
  await setUpSessionSwitch(page);
  await page.goto(`${server.url}/app?desktop=koto#cached`);
  await expect(page.getByText("原会话内容")).toBeVisible();
  const start = await page.evaluate(() => {
    const start = performance.now();
    document.querySelector<HTMLButtonElement>('[data-session-id="b"] .session')?.click();
    return start;
  });
  await expect(page.getByText("缓存中的会话内容")).toBeVisible();
  console.log("缓存正文可见耗时 ms", (await page.evaluate(() => performance.now())) - start);
  await page.evaluate(() => (window as unknown as { finishOpen: () => void }).finishOpen());
  await expect(page.getByText("目标会话内容")).toBeVisible();
  console.log("刷新正文可见耗时 ms", (await page.evaluate(() => performance.now())) - start);
});

test("切换会话只淡入目标正文，侧栏常驻且新建不闪空态", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setUpSessionSwitch(page);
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
  expect(frames.every((f) => f.opacity === "1" && f.visible.length === 1)).toBe(true);
  expect(frames.some((f) => f.visible.some((v) => v > 0 && v < 1))).toBe(true);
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

async function openRunningTools(page: Page) {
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
        readStatus: async () => ({ service: "enabled", disk: "granted", browserCount: 0 }),
        listen(fn: typeof publish) {
          publish = fn;
          window.addEventListener("finish-command", (event) => {
            const failed = (event as CustomEvent).detail === "failed";
            publish({
              ...view,
              revision: ++view.revision,
              turnActive: false,
              rows: view.rows.map((row) =>
                row.id === "t1:tool:c1"
                  ? {
                      ...row,
                      toolStatus: failed ? "failed" : "completed",
                      status: failed ? "failed" : "success",
                      text: failed ? "失败 · pnpm test" : "已完成 · pnpm test",
                      toolData: {
                        command: "pnpm test",
                        output: failed ? "FAIL demo.test.ts" : "PASS demo.test.ts",
                        exitCode: failed ? 1 : 0,
                      },
                    }
                  : row,
              ),
            });
          });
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

  return calls;
}

test("选中离线远程会话后侧栏仍只计入在线的本机", async ({ page }) => {
  await openRunningTools(page);
  const footer = page.locator("[data-sidebar-devices]");
  await expect(footer).toBeVisible();
  const update = (detail: Partial<View>) =>
    page.evaluate((patch) => {
      window.dispatchEvent(new CustomEvent("m2-update", { detail: patch }));
    }, detail);
  await update({
    machineId: "local",
    machines: [
      { machineId: "local", name: "MBP", local: true, connected: true },
      { machineId: "remote", name: "MacMini", local: false, connected: false },
    ],
  });
  await expect(footer).toHaveText("1 台设备在线");
  await update({ machineId: "remote", remote: true, connected: false });
  await expect(page.locator(".composerNotice")).toContainText("暂时无法访问远程设备");
  await expect(footer).toHaveText("1 台设备在线");
  await update({ machines: [], connectingLocal: true });
  await expect(footer.getByRole("status")).toHaveText("正在连接本机");
  await expect(page.locator(".composerNotice")).toContainText("暂时无法访问远程设备");
});

test("本机启动时只在侧栏底部显示连接进度，失败时保留重试入口", async ({ page }) => {
  await openRunningTools(page);
  const footer = page.locator("[data-sidebar-devices]");
  await expect(footer).toBeVisible();
  const update = (connected: boolean, connectingLocal: boolean) =>
    page.evaluate(
      (detail) => {
        window.dispatchEvent(new CustomEvent("m2-update", { detail }));
      },
      { connected, connectingLocal },
    );
  const warning = page.locator(".composerNotice").filter({ hasText: "未连接本机后台服务" });
  await update(false, true);
  await expect(footer.getByRole("status")).toHaveText("正在连接本机");
  await expect(warning).toBeHidden();
  await update(true, false);
  await expect(footer.getByRole("status")).toHaveCount(0);
  await expect(warning).toBeHidden();
  await update(false, false);
  await expect(warning).toBeVisible();
  await expect(warning.getByRole("button", { name: "重新连接" })).toBeVisible();
  const editor = page.getByRole("textbox", { name: "消息" });
  await editor.fill("离线草稿");
  await expect(page.getByRole("button", { name: "等待连接后发送" })).toBeEnabled();
  await expect(page.locator(".chat > .warning")).toHaveCount(0);
  await update(true, false);
  await expect(warning).toHaveCount(0);
  await expect(editor).toHaveText("离线草稿");
});

test("探测中、空工具目录和探测失败分别展示，恢复后撤下提示", async ({ page }) => {
  await openRunningTools(page);
  await expect(page.locator(".composerAnchor")).toBeVisible();
  const patch = (detail: Partial<View>) =>
    page.evaluate((data) => {
      window.dispatchEvent(new CustomEvent("m2-update", { detail: data }));
    }, detail);
  const hint = page.locator(".composerNotice");
  await patch({ harnesses: [], catalogStatus: "loading" });
  await expect(hint).toContainText("正在加载编码工具");
  await patch({ catalogStatus: "ready" });
  await expect(hint).toContainText("暂无可用的编码工具");
  await patch({ catalogStatus: "failed" });
  await expect(hint).toContainText("无法加载编码工具");
  await patch({
    catalogStatus: "ready",
    harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m1", name: "Codex" }] }],
  });
  await expect(hint).toHaveCount(0);
});

async function openToolFoldingSetting(page: Page) {
  await page.getByLabel("设置", { exact: true }).click();
  await page.locator("#settings-外观").click();
  return page.getByRole("switch", { name: "默认折叠工具调用" });
}

test("工具折叠默认关闭，重新打开工作台后保留选择", async ({ page }) => {
  await openRunningTools(page);
  const setting = await openToolFoldingSetting(page);
  await expect(setting).not.toBeChecked();
  await setting.click();
  await page.reload();
  await expect(await openToolFoldingSetting(page)).toBeChecked();
});

async function enableToolFolding(page: Page) {
  await (await openToolFoldingSetting(page)).click();
  await page.getByRole("dialog", { name: "设置" }).getByRole("button", { name: "关闭" }).click();
}

test("工具折叠隐藏运行预览，仍可手动展开和收起", async ({ page }) => {
  await openRunningTools(page);
  await enableToolFolding(page);
  const group = page.locator("[data-activity-group='true']");
  const summary = group.getByRole("button", { name: "已探索 demo.ts" });
  const command = group.getByRole("button", { name: /正在运行.*pnpm test/ });
  const tail = page.locator("button.tailStatusRow");
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(summary.locator(".stepLabelInline")).not.toHaveClass(/shimmerText/);
  await expect(group.locator("[data-step-peek='true']")).toHaveCount(0);
  await expect(command).toBeHidden();
  await expect(tail).toHaveText("正在运行 pnpm test");
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(tail).toHaveCount(0);
  await command.click();
  await expect(page.getByText("Running 2 tests...")).toBeVisible();
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(command).toBeHidden();
  await expect(tail).toHaveText("正在运行 pnpm test");
});

for (const result of ["completed", "failed"] as const) {
  test(`工具折叠在命令${result === "completed" ? "成功时收起" : "失败时展开并允许收起"}`, async ({
    page,
  }) => {
    await openRunningTools(page);
    await enableToolFolding(page);
    await page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent("finish-command", { detail }));
    }, result);
    const summary = page.getByRole("button", { name: /已探索/ });
    await expect(summary).toBeVisible();
    if (result === "failed") {
      await expect(page.getByText("FAIL demo.test.ts")).toBeVisible();
      await summary.click();
      await expect(page.getByText("FAIL demo.test.ts")).toBeHidden();
    }
    await expect(summary).toHaveAttribute("aria-expanded", "false");
  });
}

test("窄屏长命令在预览和展开后都与组标题对齐且不能横滚", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openRunningTools(page);
  await expect(page.locator(".stepPeek")).toBeVisible();
  await page.evaluate(() => {
    const command = "echo " + "a".repeat(600);
    const rows = [
      { id: "u1", kind: "user", text: "执行" },
      ...["a", "b"].map((id) => ({
        id,
        kind: "step",
        toolCallId: id,
        toolKind: "execute",
        toolTitle: command,
        toolStatus: "in_progress",
        status: "running",
        text: command,
        toolData: { command, output: command, cwd: "/repo" },
      })),
    ];
    window.dispatchEvent(new CustomEvent("m2-update", { detail: { rows } }));
  });
  await expect(page.locator(".stepPeek")).toContainText("aaaaaa");
  const checkRows = async () => {
    const result = await page
      .locator(".activityGroup")
      .first()
      .evaluate((group) => {
        const left = group.getBoundingClientRect().left;
        return [
          ...group.querySelectorAll(
            ".activityGroupHeader, .stepPeek, .activityGroupBody, .stepRowTrigger, .stepAccordionBody",
          ),
        ].map((el) => ({
          name: el.className,
          indent: el.getBoundingClientRect().left - left,
          overflow: el.scrollWidth - el.clientWidth,
        }));
      });
    expect(result.filter((r) => r.indent !== 0 || r.overflow > 0)).toEqual([]);
  };
  await checkRows();
  await page.locator(".stepPeek .stepRowTrigger").last().click();
  await expect(page.locator(".stepShellOutput")).toContainText("aaaaaa");
  const detail = page.locator(".stepAccordionScroll");
  expect(await detail.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await checkRows();
});

test("M2 真实工具流、实时预览、审批与自由回答、停止中止与继续追问", async ({ page }) => {
  const calls = await openRunningTools(page);

  // 1. Live preview (zL 144px) shows active steps while ActivityGroup is running, and clicking tail/preview pins open
  const group = page.locator("[data-activity-group='true']");
  const summary = group.getByRole("button", { name: "已探索 demo.ts" });
  const peek = page.locator("[data-step-peek='true']");
  await expect(summary).toBeVisible();
  await expect(summary.locator(".stepLabelInline")).not.toHaveClass(/shimmerText/);
  await expect(peek).toBeVisible();
  await expect(peek).toContainText("已读取");
  await expect(peek).toContainText("demo.ts");
  await expect(peek).toContainText("正在运行");
  await expect(peek).toContainText("pnpm test");
  await expect(page.locator("button.tailStatusRow")).toHaveCount(0);

  // Click nested running shell row inside live preview -> pins group open AND expands shell card with ANSI-stripped live output!
  await peek.getByRole("button", { name: /正在运行.*pnpm test/ }).click();
  await expect(group).toHaveAttribute("data-open", "true");
  await expect(page.locator(".stepShellOutput")).toContainText("Running 2 tests...");

  await enableToolFolding(page);
  await expect(page.getByText("Running 2 tests...")).toBeVisible();
  await summary.click();
  await expect(page.getByText("Running 2 tests...")).toBeHidden();
  await expect(page.locator("button.tailStatusRow")).toHaveText("正在运行 pnpm test");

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
  await approvalCard.getByRole("button", { name: "查看更改" }).click();
  await expect(approvalCard.locator("[data-inline-diff='true']")).toContainText(
    "export const b = 2;",
  );
  await expect(approvalCard.getByRole("button", { name: "拒绝" })).toBeVisible();
  await approvalCard.getByRole("button", { name: "更多授权方式" }).click();
  await expect(page.getByText("本会话允许", { exact: true })).toBeVisible();
  await expect(page.getByText("始终允许", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await approvalCard.getByRole("button", { name: "允许本次", exact: true }).click();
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
  await approvalCard.getByRole("button", { name: "查看命令" }).click();
  await expect(approvalCard).toContainText("pnpm add hono");
  await expect(approvalCard).not.toContainText("/bin/zsh -lc");
  await expect(approvalCard.getByRole("button", { name: "拒绝" })).toBeVisible();
  await expect(approvalCard.getByRole("button", { name: "更多授权方式" })).toBeVisible();
  await approvalCard.getByRole("button", { name: "允许本次" }).click();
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
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({
      kind: "answer",
      requestId: "req-ask-1",
      decision: "accept",
      answers: [{ id: "q1", selectedOptionId: "debug" }],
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

  const stopped = page.locator('[data-turn-status="stopped"]');
  await expect(stopped).toBeVisible();
  await expect(stopped).toHaveText("已停止生成");
  await expect(stopped).toHaveClass("tailStatusRow");
  await expect(stopped.locator("svg")).toHaveCount(0);
  await expect(page.locator("[data-step-status='aborted']")).toContainText("已中止");
  const input = page.getByRole("textbox", { name: "消息" });
  await expect(input).toBeEditable();
  await input.fill("继续排查刚才失败的用例");
  await input.press("Enter");
  await expect
    .poll(() => calls.findLast((call) => call.kind === "prompt"))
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
          ...Array.from({ length: 43 }, (_, index) => ({
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/tmp/koto",
            path: "/tmp/koto",
            sessionId: `history-${index}`,
            title: `历史会话 ${index}`,
            tool: "Codex",
            settled: true,
            updatedAt: Date.now() - 120_000 - index,
          })),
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
  const workingList = workingGroup.locator(".historyDockList");
  expect(await workingList.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await expect(workingList).toHaveCSS("--history-fade-bottom", "0px");
  await expect(settledGroup.locator(".historyDockList")).toHaveCSS("--history-fade-bottom", "20px");
  const settledS2Row = settledGroup.locator(".sessionRow[data-session-id='s2']");
  await expect(settledS2Row).toBeVisible();

  // Long and short groups keep the same row edges in both scrollbar modes.
  const initialMode = await page.locator("html").getAttribute("data-scrollbar");
  for (const mode of ["always", "overlay"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.scrollbar = value;
    }, mode);
    const margins = await page.locator(".historyRows, .historyDockToggle").evaluateAll((lists) =>
      lists.map((list) => {
        const nav = list.closest("nav");
        if (!nav) throw Error("Missing history navigation");
        const left = nav.getBoundingClientRect().left + nav.clientLeft;
        const rect = list.getBoundingClientRect();
        return [rect.left - left, left + nav.clientWidth - rect.right];
      }),
    );
    expect(margins.length).toBeGreaterThan(1);
    for (const pair of margins) expect(pair).toEqual([8, 8]);
  }

  await page.emulateMedia({ colorScheme: "dark" });
  const completedList = settledGroup.locator(".historyDockList");
  await completedList.evaluate((list) => list.scrollBy(0, 800));
  await expect(completedList).toHaveAttribute("data-scrolling", "true");
  const scrollbar = await completedList.evaluate((list) => {
    const thumb = getComputedStyle(list, "::-webkit-scrollbar-thumb");
    return {
      track: getComputedStyle(list, "::-webkit-scrollbar-track").backgroundColor,
      width:
        parseFloat(getComputedStyle(list, "::-webkit-scrollbar").width) -
        2 * parseFloat(thumb.borderLeftWidth),
      color: thumb.backgroundColor,
    };
  });
  expect(scrollbar.track).toBe("rgba(0, 0, 0, 0)");
  expect(scrollbar.width).toBe(4);
  expect(scrollbar.color).not.toBe("rgba(0, 0, 0, 0)");
  await expect(completedList).not.toHaveAttribute("data-scrolling", "true");
  await completedList.evaluate((list) => list.scrollTo(0, 0));
  await page.evaluate((mode) => {
    if (mode) document.documentElement.dataset.scrollbar = mode;
  }, initialMode);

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
    let s1RowRunning = true;
    let s2Running = false;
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
            running: s2Running,
            settled: Boolean(settledMap.s2),
            attention: false,
            updatedAt:
              s2Running && activeId === "s2" ? "2026-12-17T13:00:00Z" : "2026-12-17T09:00:00Z",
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
            // Intentionally keep stale row.running=true until next directory refresh (openProject)
            running: s1RowRunning,
            settled: false,
            attention: false,
            updatedAt:
              s2Running && activeId === "s1" ? "2026-12-17T13:00:00Z" : "2026-12-17T12:00:00Z",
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
      setSecondRunning: (running: boolean) => {
        s2Running = running;
        listener?.(buildView());
      },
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
            if (!turnActive) s1RowRunning = false;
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

  // A new working row goes first even with an older timestamp. Refreshing s1 on
  // selection must not move it above s2.
  const setSecondRunning = (running: boolean) =>
    page.evaluate((value) => {
      (window as unknown as { setSecondRunning: (value: boolean) => void }).setSecondRunning(value);
    }, running);
  await setSecondRunning(true);
  await expect(activeGroup.locator(".sessionRow")).toHaveCount(1);
  await workingToggle.click();
  const firstWorking = workingGroup.locator(".sessionRow").first();
  await expect(firstWorking).toHaveAttribute("data-session-id", "s2");
  await firstWorking.locator(".session").click();
  await expect(firstWorking.locator(".session")).toHaveAttribute("aria-current", "true");
  await s1WorkingRow.locator(".session").click();
  await expect(s1WorkingRow.locator(".session")).toHaveAttribute("aria-current", "true");
  await expect(firstWorking).toHaveAttribute("data-session-id", "s2");
  await setSecondRunning(false);
  await expect(firstWorking).toHaveAttribute("data-session-id", "s1");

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

test("M3 会话重命名、删除默认保留工作树、待审批归入需要关注、中断/不可恢复提示、丢回执恢复与多智能体切换", async ({
  page,
}) => {
  const intents: Intent[] = [];
  await page.exposeFunction("recordM3Intent", (intent: Intent) => intents.push(intent));
  await page.addInitScript(() => {
    let listener: ((v: View) => void) | undefined;
    let rev = 1;
    let activeId: string | undefined = "s-attn";
    let pendingState = false;
    let returnableId: string | undefined;
    const titles: Record<string, string> = {
      "s-attn": "待审批 Codex 会话",
      "s-claude": "Claude 后台重构",
      "s-agy": "Antigravity 调试",
      "s-acp": "Custom ACP 会话",
    };
    const deleted = new Set<string>();
    const drafts: Record<string, string> = {
      "s-attn": "",
      "s-claude": "Claude 已保存草稿",
    };

    const buildView = (): View => {
      rev += 1;
      const items = [
        {
          sessionId: "s-attn",
          title: titles["s-attn"] ?? "待审批 Codex 会话",
          tool: "Codex",
          project: "潮汐",
          projectId: "p1",
          projectPath: "/repo/tide",
          path: "/repo/tide",
          branch: "feat/m3",
          worktreeId: "wt-1",
          machine: "本机",
          machineId: "local",
          updatedAt: "2026-12-18T01:00:00.000Z",
          running: true,
          attention: true,
          settled: false,
          online: true,
        },
        {
          sessionId: "s-claude",
          title: titles["s-claude"] ?? "Claude 后台重构",
          tool: "Claude",
          project: "潮汐",
          projectId: "p1",
          projectPath: "/repo/tide",
          path: "/repo/tide",
          branch: "main",
          machine: "本机",
          machineId: "local",
          updatedAt: "2026-12-18T00:50:00.000Z",
          running: false,
          attention: false,
          settled: false,
          online: true,
        },
        {
          sessionId: "s-agy",
          title: titles["s-agy"] ?? "Antigravity 调试",
          tool: "Antigravity",
          project: "潮汐",
          projectId: "p1",
          projectPath: "/repo/tide",
          path: "/repo/tide",
          branch: "main",
          machine: "本机",
          machineId: "local",
          updatedAt: "2026-12-18T00:40:00.000Z",
          running: false,
          attention: false,
          settled: false,
          online: true,
        },
        {
          sessionId: "s-acp",
          title: titles["s-acp"] ?? "Custom ACP 会话",
          tool: "ACP",
          project: "潮汐",
          projectId: "p1",
          projectPath: "/repo/tide",
          path: "/repo/tide",
          branch: "main",
          machine: "本机",
          machineId: "local",
          updatedAt: "2026-12-18T00:30:00.000Z",
          running: false,
          attention: false,
          settled: false,
          online: true,
        },
      ].filter((item) => !deleted.has(item.sessionId));

      const activeItem = activeId ? items.find((i) => i.sessionId === activeId) : undefined;
      const harnessId =
        activeItem?.tool === "Claude"
          ? "claude"
          : activeItem?.tool === "Antigravity"
            ? "antigravity"
            : activeItem?.tool === "ACP"
              ? "acp"
              : "codex";

      const rows: View["rows"] =
        activeId === "s-attn"
          ? [
              { id: "u1", kind: "user", text: "执行构建", timestamp: 1700000001000 },
              {
                id: "int1",
                kind: "step",
                text: "本次执行已中断",
                eventKind: "turn_interrupted",
                errorMessage: "Machine daemon restarted while turn was in progress",
                timestamp: 1700000002000,
              },
              { id: "u2", kind: "user", text: "继续上一轮", timestamp: 1700000003000 },
              {
                id: "fail1",
                kind: "step",
                text: "本次执行失败",
                eventKind: "turn_failed",
                errorMessage: "无法恢复原智能体上下文，已停止续聊，请新建会话继续。",
                timestamp: 1700000004000,
              },
            ]
          : activeId === "s-claude"
            ? [{ id: "uc1", kind: "user", text: "分析模块", timestamp: 1700000001000 }]
            : [];

      return {
        revision: rev,
        connected: true,
        targetKey: "local",
        machineId: "local",
        projects: [{ id: "p1", name: "潮汐", path: "/repo/tide" }],
        projectId: "p1",
        directory: {
          items,
          locations: [
            {
              machineId: "local",
              machine: "本机",
              online: true,
              projects: [{ id: "p1", name: "潮汐", path: "/repo/tide" }],
            },
          ],
        },
        ...(activeItem
          ? {
              sessionId: activeItem.sessionId,
              session: {
                title: activeItem.title,
                cwd: activeItem.path,
                branch: activeItem.branch,
                ...(activeItem.worktreeId ? { worktreeId: activeItem.worktreeId } : {}),
              },
              strategy: {
                harnessId,
                model: `${harnessId}-m1`,
                runtimeMode: "approval-required",
                levels: [{ value: "high", label: "高" }],
                settled: false,
                capabilities: { steerTurn: harnessId === "codex" },
              },
              turnActive: activeItem.sessionId === "s-attn",
              requests:
                activeItem.sessionId === "s-attn"
                  ? [
                      {
                        sessionId: "s-attn",
                        turnId: "t-1",
                        requestId: "r-1",
                        kind: "permission",
                        title: "运行命令",
                        decisions: ["accept", "decline"],
                      },
                    ]
                  : [],
              composerTarget: { projectId: "p1", sessionId: activeItem.sessionId },
              composer: {
                projectId: "p1",
                sessionId: activeItem.sessionId,
                prompt: drafts[activeItem.sessionId] ?? "",
              },
              detail: "ready" as const,
            }
          : {
              composerTarget: { projectId: "p1" },
              composer: { projectId: "p1", prompt: "" },
              detail: "idle" as const,
            }),
        rows,
        pending: pendingState,
        ...(returnableId ? { returnableId } : {}),
        harnesses: [
          {
            id: "codex",
            name: "Codex",
            models: [
              { id: "codex-m1", name: "GPT-5.3 Codex", levels: [{ value: "high", label: "高" }] },
            ],
          },
          {
            id: "claude",
            name: "Claude Code",
            models: [
              {
                id: "claude-m1",
                name: "Claude Sonnet 4.6",
                levels: [{ value: "high", label: "高" }],
              },
            ],
          },
          {
            id: "antigravity",
            name: "Antigravity",
            models: [
              {
                id: "antigravity-m1",
                name: "Gemini 4 Neon",
                levels: [{ value: "high", label: "高" }],
              },
            ],
          },
          {
            id: "acp",
            name: "Custom ACP",
            models: [{ id: "acp-m1", name: "Local ACP", levels: [] }],
          },
        ],
      };
    };

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      simulatePendingReceipt: () => {
        pendingState = true;
        returnableId = "act-lost-1";
        listener?.(buildView());
      },
      koto: {
        listen(fn: (v: View) => void) {
          listener = fn;
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as unknown as { recordM3Intent: (i: Intent) => Promise<void> }
          ).recordM3Intent(intent);
          if (intent.kind === "draft" && intent.sessionId) {
            drafts[intent.sessionId] = intent.prompt;
          }
          if (intent.kind === "openProject" && intent.sessionId) {
            activeId = intent.sessionId;
          }
          if (intent.kind === "newSession") {
            activeId = undefined;
          }
          if (intent.kind === "renameSession") {
            titles[intent.sessionId] = intent.title;
          }
          if (intent.kind === "deleteSession") {
            deleted.add(intent.sessionId);
            if (activeId === intent.sessionId) activeId = undefined;
          }
          if (intent.kind === "returnToDraft") {
            pendingState = false;
            returnableId = undefined;
          }
          const next = buildView();
          listener?.(next);
          return next;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Active session awaiting approval MUST be in "需要关注" (not "工作中") & all 4 harnesses visible
  const attentionGroup = page.locator("section[data-session-group='需要关注']");
  await expect(attentionGroup.locator(".sessionRow[data-session-id='s-attn']")).toBeVisible();
  await expect(page.locator("section[data-session-group='工作中']")).toHaveCount(0);
  await expect(page.locator(".sessionRow[data-session-id='s-claude']")).toBeVisible();
  await expect(page.locator(".sessionRow[data-session-id='s-agy']")).toBeVisible();
  await expect(page.locator(".sessionRow[data-session-id='s-acp']")).toBeVisible();

  // 2. Interrupted turn & unresumable context failure render distinct Chinese messages
  await expect(page.locator("[data-turn-status='interrupted']")).toContainText(
    "后台服务重启，执行已中断",
  );
  await expect(page.locator("[data-turn-status='stopped']")).toHaveCount(0);
  await expect(page.locator("[data-turn-status='unresumable']")).toContainText(
    "无法恢复原智能体上下文",
  );

  // 3. Rename non-active Claude session inline via context menu (left-aligned menu, no modal, zero row height shift)
  const claudeRow = page.locator(".sessionRow[data-session-id='s-claude']");
  const heightBeforeRename = (await claudeRow.boundingBox())?.height ?? 0;
  await claudeRow.locator(".session").click({ button: "right" });
  const renameMenuItem = page.getByRole("menuitem", { name: "重命名" });
  await expect(renameMenuItem).toBeVisible();
  // Context menu items must be left-aligned (label sits right beside leading icon, not pushed right)
  const menuGap = await renameMenuItem.evaluate((el) => {
    const icon = el.querySelector("svg");
    const label = el.querySelector("span");
    if (!icon || !label) return 999;
    return label.getBoundingClientRect().left - icon.getBoundingClientRect().right;
  });
  expect(menuGap).toBeGreaterThanOrEqual(0);
  expect(menuGap).toBeLessThanOrEqual(16);
  await renameMenuItem.click();
  const inlineInput = claudeRow.locator(".sessionInlineRenameInput");
  await expect(inlineInput).toBeVisible();
  await expect(inlineInput).toBeFocused();
  const heightDuringRename = (await claudeRow.boundingBox())?.height ?? 0;
  expect(Math.abs(heightDuringRename - heightBeforeRename)).toBeLessThanOrEqual(1);
  await inlineInput.fill("已重命名 Claude");
  await inlineInput.press("Enter");
  await expect(inlineInput).toHaveCount(0);
  await expect(claudeRow).toContainText("已重命名 Claude");

  // 3b. Clicking to switch sessions must NOT leave hover action sticky once pointer moves away
  await claudeRow.locator(".session").click();
  await page.mouse.move(700, 300);
  await expect
    .poll(() =>
      claudeRow
        .locator(".sessionStatusAction")
        .evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity)),
    )
    .toBe(0);
  // Switch back to s-attn for remaining checks
  await page.locator(".sessionRow[data-session-id='s-attn'] .session").click();
  await page.mouse.move(700, 300);

  // 4. Delete session with worktree defaults to preserving worktree (unchecked!)
  await page.locator(".sessionRow[data-session-id='s-attn'] .session").click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除会话…" }).click();
  const wtCheckbox = page.locator("[data-delete-session-dialog] input[type='checkbox']");
  await expect(wtCheckbox).toBeVisible();
  await expect(wtCheckbox).not.toBeChecked();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect
    .poll(() => intents.find((i) => i.kind === "deleteSession"))
    .toMatchObject({ kind: "deleteSession", sessionId: "s-attn", confirmed: true });
  expect(
    (intents.find((i) => i.kind === "deleteSession") as { confirmedWorktreeId?: string })
      ?.confirmedWorktreeId,
  ).toBeUndefined();

  // 5. Switch to Claude session -> restored saved draft; simulate dropped receipt -> sidebar stays usable & returnToDraft needs confirm
  await page.locator(".sessionRow[data-session-id='s-claude'] .session").click();
  const input = page.getByRole("textbox", { name: "消息" });
  await expect(input).toHaveText("Claude 已保存草稿");

  await page.evaluate(() =>
    (window as unknown as { simulatePendingReceipt: () => void }).simulatePendingReceipt(),
  );
  await expect(page.locator("[data-pending-receipt='true']")).toContainText("请勿重复发送");
  await page.getByRole("button", { name: "核对发送结果" }).click();
  await expect.poll(() => intents.some((i) => i.kind === "refresh")).toBe(true);
  await page.getByRole("button", { name: "退回编辑" }).click();
  await page.getByRole("button", { name: "确认退回编辑" }).click();
  await expect
    .poll(() => intents.find((i) => i.kind === "returnToDraft"))
    .toMatchObject({ kind: "returnToDraft", pendingId: "act-lost-1" });

  // 6. New session has no duplicate top harness selector; switching to Antigravity in composer picker sends with harnessId: "antigravity"
  await page.locator(".navTools [aria-label=新建会话]").click();
  await expect(page.getByLabel("选择编码智能体")).toHaveCount(0);
  await page.locator(".composerModelTrigger").click();
  await page.getByRole("menuitem", { name: /模型/ }).hover();
  await page.getByRole("menuitemradio", { name: "Gemini 4 Neon" }).click();
  await input.fill("你好 Antigravity");
  await input.press("Enter");
  await expect
    .poll(() => intents.find((i) => i.kind === "send"))
    .toMatchObject({
      kind: "send",
      harnessId: "antigravity",
      model: "antigravity-m1",
      prompt: "你好 Antigravity",
    });
});

test("编码工具设置：账号套餐与版本、自定义名称、差异化 Home 目录、环境变量与模型显隐和默认设置", async ({
  page,
}) => {
  const settingsCalls: unknown[] = [];
  await page.exposeFunction("recordSettingsCall", (call: unknown) => {
    settingsCalls.push(call);
  });

  await page.addInitScript(() => {
    let listener: ((v: unknown) => void) | undefined;
    let rev = 1;
    const configs: Record<
      string,
      {
        harnessId: string;
        enabled: boolean;
        displayName?: string;
        cliPath?: string;
        cliArgs?: string[];
        homeDir?: string;
        env?: Record<string, string>;
        defaultModel?: string;
        hiddenModels?: string[];
        customModels?: Array<{ id: string; name?: string }>;
      }
    > = {
      codex: { harnessId: "codex", enabled: true },
      antigravity: { harnessId: "antigravity", enabled: true },
      claude: { harnessId: "claude", enabled: true },
      acp: { harnessId: "acp", enabled: true },
    };

    const buildHarnesses = () => {
      const codexCfg = configs.codex ?? { harnessId: "codex", enabled: true };
      const codexBaseModels = [
        { id: "gpt-6.3-astra", name: "GPT-6.3-Astra", levels: [{ value: "high", label: "高" }] },
        { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", levels: [{ value: "medium", label: "中" }] },
        { id: "gpt-6.1-terra", name: "GPT-6.1-Terra", levels: [{ value: "low", label: "低" }] },
      ];
      const codexCustom = (codexCfg.customModels ?? []).map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        custom: true,
      }));
      const codexAll = [...codexBaseModels, ...codexCustom];
      const codexHidden = new Set(codexCfg.hiddenModels ?? []);
      const codexVisible = codexAll.filter((m) => !codexHidden.has(m.id));
      const codexDefault =
        codexCfg.defaultModel ?? codexVisible[0]?.id ?? codexAll[0]?.id ?? "gpt-6.3-astra";

      const agyCfg = configs.antigravity ?? { harnessId: "antigravity", enabled: true };
      return [
        {
          id: "codex",
          name: codexCfg.displayName ?? "Codex",
          ...(codexCfg.displayName ? { customDisplayName: codexCfg.displayName } : {}),
          defaultDisplayName: "Codex",
          enabled: codexCfg.enabled,
          status: "ready",
          version: "0.178.0",
          resolvedCliPath: "/Users/dev/.local/bin/codex",
          ...(codexCfg.cliPath ? { cliPath: codexCfg.cliPath } : {}),
          ...(codexCfg.cliArgs ? { cliArgs: codexCfg.cliArgs } : {}),
          ...(codexCfg.homeDir ? { homeDir: codexCfg.homeDir } : {}),
          detectedHomeDir: "/Users/dev/.codex",
          account: {
            email: "dev@example.com",
            plan: "ChatGPT Pro 100",
            authType: "chatgpt",
          },
          defaultModel: codexDefault,
          ...(codexCfg.defaultModel ? { configuredDefaultModel: codexCfg.defaultModel } : {}),
          detectedDefaultModel: "gpt-6.3-astra",
          ...(codexCfg.hiddenModels?.length ? { hiddenModels: codexCfg.hiddenModels } : {}),
          ...(codexCfg.customModels?.length ? { customModels: codexCfg.customModels } : {}),
          models: codexAll,
        },
        {
          id: "antigravity",
          name: agyCfg.displayName ?? "Antigravity",
          defaultDisplayName: "Antigravity",
          enabled: agyCfg.enabled,
          status: "ready",
          version: "1.6.0",
          resolvedCliPath: "/Users/dev/.local/bin/agy",
          account: {
            plan: "Google AI Ultra",
            authType: "oauth-personal",
          },
          defaultModel: "gemini-4-neon",
          detectedDefaultModel: "gemini-4-neon",
          models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }],
        },
        {
          id: "claude",
          name: "Claude Code",
          defaultDisplayName: "Claude Code",
          enabled: true,
          status: "not_installed",
          unavailable: "尚未安装",
          installHint: "npm install -g @anthropic-ai/claude-code",
          models: [],
        },
        {
          id: "acp",
          name: "Custom ACP",
          defaultDisplayName: "Custom ACP",
          enabled: true,
          status: "not_installed",
          unavailable: "尚未安装",
          models: [],
        },
      ];
    };

    let pendingPrompt: string | undefined;
    let resolveSend: (() => void) | undefined;
    const buildView = () => ({
      revision: rev++,
      targetKey: "local",
      connected: true,
      machineId: "m1",
      projectId: "p1",
      projects: [{ id: "p1", name: "Koto", path: "/repo" }],
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "Koto", path: "/repo" }],
          },
        ],
        items: [],
      },
      localHome: "/Users/dev",
      harnesses: buildHarnesses(),
      pending: Boolean(pendingPrompt),
      rows: pendingPrompt ? [{ id: "pending:user", kind: "user", text: pendingPrompt }] : [],
      detail: "ready",
    });

    const emit = () => listener?.(buildView());
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 0 };
        },
        listen(fn: (v: unknown) => void) {
          listener = fn;
          return () => {
            listener = undefined;
          };
        },
        async local(intent: { kind?: string; prompt?: string }) {
          if (intent?.kind === "send" && intent.prompt) {
            pendingPrompt = intent.prompt;
            emit();
            await new Promise<void>((resolve) => {
              resolveSend = resolve;
            });
            pendingPrompt = undefined;
          }
          return buildView();
        },
        finishColdStart() {
          resolveSend?.();
          resolveSend = undefined;
        },
        async settings(req: { kind: string; patch?: Record<string, unknown> }) {
          (window as unknown as { recordSettingsCall: (c: unknown) => void }).recordSettingsCall(
            req,
          );
          if (req.kind === "pickToolPath") return { pickedPath: "/opt/tools/codex" };
          if (req.kind === "tool" && req.patch && typeof req.patch.harnessId === "string") {
            const id = req.patch.harnessId;
            const prev = configs[id] ?? { harnessId: id, enabled: true };
            const next = { ...prev };
            if (typeof req.patch.enabled === "boolean") next.enabled = req.patch.enabled;
            if (typeof req.patch.displayName === "string") {
              const trimmed = req.patch.displayName.trim();
              if (trimmed) next.displayName = trimmed;
              else delete next.displayName;
            }
            if (typeof req.patch.cliPath === "string") {
              const trimmed = req.patch.cliPath.trim();
              if (trimmed) next.cliPath = trimmed;
              else delete next.cliPath;
            }
            if (Array.isArray(req.patch.cliArgs)) {
              next.cliArgs = req.patch.cliArgs as string[];
            }
            if (typeof req.patch.homeDir === "string") {
              const trimmed = req.patch.homeDir.trim();
              if (trimmed) next.homeDir = trimmed;
              else delete next.homeDir;
            }
            if (req.patch.env && typeof req.patch.env === "object") {
              next.env = req.patch.env as Record<string, string>;
            }
            if (typeof req.patch.defaultModel === "string") {
              const trimmed = req.patch.defaultModel.trim();
              if (trimmed) next.defaultModel = trimmed;
              else delete next.defaultModel;
            }
            if (Array.isArray(req.patch.hiddenModels)) {
              next.hiddenModels = req.patch.hiddenModels as string[];
            }
            if (Array.isArray(req.patch.customModels)) {
              next.customModels = req.patch.customModels as Array<{ id: string; name?: string }>;
            }
            configs[id] = next;
            emit();
          }
          if (req.kind === "probe") {
            emit();
          }
          return { tools: Object.values(configs) };
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // Open Settings -> 编码工具
  await page.getByRole("button", { name: "设置" }).click();
  await page.locator("#settings-编码工具").click();

  // 0. Custom ACP tab is hidden from the settings bar
  await expect(page.locator("[data-harness-tab='acp']")).toHaveCount(0);

  const tabs = page.locator("[data-harness-tab]");
  const agyTab = page.locator("[data-harness-tab='antigravity']");
  const codexTab = page.locator("[data-harness-tab='codex']");
  const source = await agyTab.boundingBox();
  const destination = await codexTab.boundingBox();
  if (!source || !destination) throw Error("Missing tool tabs");
  const dragAcross = async () => {
    await page.mouse.move(source.x + source.width / 2, source.y + 16);
    await page.mouse.down();
    await page.mouse.move(destination.x + destination.width / 2, destination.y + 16, { steps: 8 });
    await expect(codexTab).toHaveAttribute("data-drop", "before");
  };
  await dragAcross();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(tabs.first()).toHaveAttribute("data-harness-tab", "codex");
  await dragAcross();
  await page.mouse.up();
  await expect(tabs.first()).toHaveAttribute("data-harness-tab", "antigravity");
  await expect(codexTab).toHaveAttribute("aria-selected", "true");
  await codexTab.press("Alt+ArrowLeft");
  await expect(tabs.first()).toHaveAttribute("data-harness-tab", "codex");
  await codexTab.press("Alt+ArrowRight");
  await expect(tabs.first()).toHaveAttribute("data-harness-tab", "antigravity");
  await expect(codexTab).toBeFocused();
  await page.reload();
  await page.getByRole("button", { name: "设置" }).click();
  await page.locator("#settings-编码工具").click();
  await expect(tabs.first()).toHaveAttribute("data-harness-tab", "antigravity");
  await agyTab.press("ArrowRight");
  await expect(codexTab).toHaveAttribute("aria-selected", "true");

  // 1. Codex shows version, authenticated account + plan, and CODEX_HOME path
  const codexSection = page.locator("[data-harness-section='codex']");
  await expect(codexSection).toBeVisible();
  await expect(codexSection.locator("[data-harness-version='0.178.0']")).toHaveText("v0.178.0");
  await expect(codexSection.locator("[data-harness-account='true']")).toContainText(
    "dev@example.com · ChatGPT Pro 100",
  );
  await expect(codexSection.locator("[data-harness-home-field='true']")).toContainText(
    "Codex 主目录",
  );
  await codexSection.getByRole("button", { name: "选择可执行文件路径" }).click();
  await expect(codexSection.locator("#harness-cli-codex")).toHaveValue("/opt/tools/codex");
  await codexSection.getByRole("button", { name: "应用", exact: true }).click();
  await codexSection.getByRole("button", { name: "恢复自动" }).click();
  await expect(codexSection.locator("#harness-cli-codex")).toHaveValue("~/.local/bin/codex");
  // Switches & text inputs carry data-settings-action for real preload user-gesture checks
  await expect(codexSection.getByRole("switch", { name: "启用 Codex" })).toHaveAttribute(
    "data-settings-action",
    '["local","codex"]',
  );
  await expect(
    codexSection.getByRole("switch", { name: "在选择器中显示 GPT-6.3-Astra" }),
  ).toHaveAttribute("data-settings-action", '["local","codex"]');

  // 2. Switch to Antigravity: shows version & Google AI Ultra, and does NOT show a custom home path
  await page.locator("[data-harness-tab='antigravity']").click();
  const agySection = page.locator("[data-harness-section='antigravity']");
  await expect(agySection.locator("[data-harness-version='1.6.0']")).toHaveText("v1.6.0");
  await expect(agySection.locator("[data-harness-account='true']")).toContainText(
    "Google AI Ultra",
  );
  await expect(agySection.locator("[data-harness-home-field='true']")).toHaveCount(0);

  // 3. Switch back to Codex: edit custom display name (Enter), env var (blur), hide model, set default model
  await page.locator("[data-harness-tab='codex']").click();
  await codexSection.locator("#harness-name-codex").fill("我的 Codex");
  // No manual Save button appears; pressing Enter commits immediately and notifies via floating Toast
  await expect(codexSection.getByRole("button", { name: "保存" })).toHaveCount(0);
  await codexSection.locator("#harness-name-codex").press("Enter");
  await expect(codexSection.locator("h3")).toHaveText("我的 Codex");
  await expect(codexSection.locator(".harnessFeedbackBanner")).toHaveCount(0);
  await expect(page.locator("[data-floating='true'] [role='status']").first()).toContainText(
    "显示名称已更新",
  );

  await codexSection.getByRole("button", { name: "添加变量" }).click();
  await codexSection.getByLabel("变量名").fill("OPENAI_BASE_URL");
  await codexSection.getByLabel("变量值", { exact: true }).fill("https://proxy.example.test/v1");
  // Blurring out of the env row commits automatically with no manual save button
  await expect(codexSection.getByRole("button", { name: "保存变量" })).toHaveCount(0);
  await codexSection.getByLabel("变量值", { exact: true }).blur();
  await expect
    .poll(() =>
      settingsCalls.some(
        (c) =>
          typeof c === "object" &&
          c !== null &&
          (c as { kind?: string; patch?: { env?: Record<string, string> } }).kind === "tool" &&
          (c as { patch?: { env?: Record<string, string> } }).patch?.env?.OPENAI_BASE_URL ===
            "https://proxy.example.test/v1",
      ),
    )
    .toBe(true);

  await codexSection.getByRole("button", { name: "添加变量" }).click();
  const secret = codexSection.locator("[data-harness-env-row]").last();
  await expect(secret.getByRole("button", { name: "显示变量值" }).locator("svg")).toHaveCSS(
    "width",
    "16px",
  );
  await secret.getByLabel("变量名").fill("EXAMPLE_API_KEY");
  const value = secret.getByLabel("变量值", { exact: true });
  await value.fill("sample-value");
  await expect(secret.getByLabel("变量名")).toHaveValue("EXAMPLE_API_KEY");
  await expect(value).toHaveValue("sample-value");
  await expect(value).toHaveAttribute("type", "password");
  await secret.getByRole("button", { name: "显示变量值" }).click();
  await expect(value).toHaveAttribute("type", "text");
  await secret.getByRole("button", { name: "隐藏变量值" }).click();
  await expect(value).toHaveAttribute("type", "password");
  await value.blur();
  await expect
    .poll(() =>
      settingsCalls.some(
        (c) =>
          (c as { patch?: { env?: Record<string, string> } }).patch?.env?.EXAMPLE_API_KEY ===
          "sample-value",
      ),
    )
    .toBe(true);
  await codexSection.locator("[data-setting-id=harness-models]").scrollIntoViewIfNeeded();
  await value.fill("discarded");
  await value.press("Escape");
  await expect(value).toHaveValue("sample-value");
  await value.blur();
  for (const [action, count] of [
    ["停用全部模型", 3],
    ["启用全部模型", 0],
  ] as const) {
    await codexSection.getByRole("button", { name: "批量管理" }).click();
    const item = page.getByRole("menuitem", { name: new RegExp(action) });
    await expectMenuInsets(item);
    await item.click();
    await expect(codexSection.locator("[data-harness-model-hidden=true]")).toHaveCount(count);
  }
  await codexSection.getByRole("switch", { name: "在选择器中显示 GPT-6.3-Astra" }).click();
  await expect(codexSection.locator("[data-harness-hidden-group='true']")).toBeVisible();
  await expect(
    codexSection.locator(
      "[data-harness-model-id='gpt-6.3-astra'][data-harness-model-hidden='true']",
    ),
  ).toBeVisible();
  await expect(codexSection.locator("[data-harness-model-summary='true']")).toContainText(
    "已启用 2 个，共 3 个",
  );

  await codexSection.getByRole("combobox", { name: "模型显示范围" }).click();
  await page.getByRole("option", { name: "已停用" }).click();
  await expect(codexSection.locator("[data-harness-model-id]")).toHaveCount(1);
  await codexSection.getByRole("combobox", { name: "模型显示范围" }).click();
  await page.getByRole("option", { name: "全部", exact: true }).click();
  // Set GPT-6.1-Terra as default explicitly
  await codexSection.getByRole("button", { name: "将 GPT-6.1-Terra 设为默认模型" }).click();
  await expect(
    codexSection.locator("[data-harness-model-id='gpt-6.1-terra'] .harnessModelTag.isDefault"),
  ).toHaveText("默认");

  expect(await page.getByText(/已将 .* 设为默认模型/).count()).toBe(0);
  // Also rename Antigravity to a custom Chinese name ("反重力") to verify model picker keeps Antigravity icon
  await page.locator("[data-harness-tab='antigravity']").click();
  await agySection.locator("#harness-name-antigravity").fill("反重力");
  await agySection.locator("#harness-name-antigravity").press("Enter");
  await expect(agySection.locator("h3")).toHaveText("反重力");

  // Close settings and verify no top harness selector, Composer model picker shows custom names with true harness icons and hides Custom ACP & GPT-6.3-Astra
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("选择编码智能体")).toHaveCount(0);
  const modelTrigger = page.locator(".composerModelTrigger");
  await expect(modelTrigger).toContainText("GPT-6.1-Terra");
  await modelTrigger.click();
  await page.getByRole("menuitem", { name: /模型/ }).hover();
  await expect(page.locator("[data-harness-group='codex']")).toContainText("我的 Codex");
  await expect(page.locator("[data-harness-group='antigravity']")).toContainText("反重力");
  await expect(page.locator("[data-harness-group]").first()).toHaveAttribute(
    "data-harness-group",
    "antigravity",
  );
  // Antigravity group header must NOT fall back to the codexMark (GPT) icon
  await expect(page.locator("[data-harness-group='antigravity'] img.codexMark")).toHaveCount(0);
  await expect(page.locator("[data-harness-group='antigravity'] img")).toHaveCount(1);
  await expect(page.locator("[data-harness-group='acp']")).toHaveCount(0);
  await expect(page.getByText("GPT-6.2-Sol")).toBeVisible();
  await expect(page.getByText("GPT-6.3-Astra")).toHaveCount(0);

  // Select Antigravity model ("Gemini 4 Neon") and send: during cold-start CLI launch, show shimmer "正在启动反重力" instead of pending receipt warning banner
  await page.getByRole("menuitemradio", { name: "Gemini 4 Neon" }).click();
  const composerInput = page.locator(".composer [role=textbox], .composer textarea").first();
  await composerInput.fill("你好哈哈");
  await composerInput.press("Enter");
  await expect(page.locator(".tailStatusRow .shimmerText")).toHaveText("正在启动反重力");
  await expect(page.locator("[data-pending-receipt='true']")).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { koto: { finishColdStart: () => void } }).koto.finishColdStart(),
  );
});

test("工具栏实时预览在步骤间隙不反复折叠、新消息渐显、分支动态更新且完成后继续吸底到变更卡片", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.addInitScript(() => {
    let publish: (v: View) => void = () => {};
    let currentBranch = "main";
    let workspaceOptionsCalls = 0;

    const longMarkdown = Array.from(
      { length: 24 },
      (_, idx) => `### 第 ${idx + 1} 节\n\n已完成第 ${idx + 1} 项配置与代码初始化。`,
    ).join("\n\n");

    let view: View = {
      revision: 1,
      connected: true,
      projects: [{ id: "p1", name: "workspace", path: "/repo/workspace" }],
      projectId: "p1",
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          defaultModel: "gpt-6.3-astra",
          models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", levels: [] }],
        },
      ],
      workspaceOptions: {
        projectId: "p1",
        path: "/repo/workspace",
        git: true,
        currentBranch,
        localBranches: ["main", "feat/hono-hello-world"],
        branches: ["main", "feat/hono-hello-world"],
        worktrees: [],
      },
      strategy: {
        harnessId: "codex",
        model: "gpt-6.3-astra",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
        capabilities: { steerTurn: true, planStream: true, diffStream: true },
      },
      sessionId: "s1",
      session: { title: "分支与吸底验收", cwd: "/repo/workspace", branch: "main" },
      turnActive: true,
      detail: "ready",
      pending: false,
      rows: [
        {
          id: "u1",
          kind: "user",
          text: "请拉一个分支并初始化 hono 项目",
          timestamp: Date.now(),
        },
        {
          id: "st1",
          kind: "step",
          toolCallId: "tc1",
          toolKind: "read",
          status: "success",
          title: "读取文件",
          text: "README.md",
          startedAtMs: 1000,
          completedAtMs: 1100,
        },
        {
          id: "st2",
          kind: "step",
          toolCallId: "tc2",
          toolKind: "execute",
          status: "running",
          title: "运行命令",
          text: "git checkout -b feat/hono-hello-world",
          startedAtMs: 1200,
        },
      ],
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "workspace", path: "/repo/workspace" }],
          },
        ],
        items: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "workspace",
            projectPath: "/repo/workspace",
            sessionId: "s1",
            title: "分支与吸底验收",
            tool: "Codex",
            updatedAt: new Date().toISOString(),
            path: "/repo/workspace",
            branch: "main",
            running: true,
            settled: false,
          },
        ],
      },
    };

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      kotoTestState: {
        getWorkspaceOptionsCalls: () => workspaceOptionsCalls,
        finishCommandAndSwitchBranch() {
          currentBranch = "feat/hono-hello-world";
          view = {
            ...view,
            revision: ++view.revision,
            rows: [
              ...view.rows.slice(0, 2),
              {
                id: "st2",
                kind: "step",
                toolCallId: "tc2",
                toolKind: "execute",
                status: "success",
                title: "运行命令",
                text: "git checkout -b feat/hono-hello-world",
                startedAtMs: 1200,
                completedAtMs: 1600,
              },
            ],
          };
          publish(view);
        },
        streamLongReply() {
          view = {
            ...view,
            revision: ++view.revision,
            rows: [
              ...view.rows,
              {
                id: "a1",
                kind: "assistant",
                text: longMarkdown,
                status: "running",
                timestamp: Date.now(),
              },
            ],
          };
          publish(view);
        },
        finishTurnWithChanges() {
          view = {
            ...view,
            revision: ++view.revision,
            turnActive: false,
            rows: [
              ...view.rows.slice(0, -1),
              {
                id: "a1",
                kind: "assistant",
                text: longMarkdown,
                status: "success",
                timestamp: Date.now(),
              },
              {
                id: "diff-1",
                kind: "step",
                eventKind: "diff",
                status: "success",
                text: "diff",
                diffFiles: [
                  { path: "package.json", additions: 24, deletions: 0, status: "added" },
                  { path: "tsconfig.json", additions: 18, deletions: 0, status: "added" },
                  { path: "src/index.ts", additions: 32, deletions: 0, status: "added" },
                  { path: "src/app.ts", additions: 28, deletions: 0, status: "added" },
                  { path: "src/routes.ts", additions: 19, deletions: 0, status: "added" },
                  { path: "README.md", additions: 14, deletions: 2, status: "modified" },
                ],
              },
            ],
          };
          publish(view);
        },
      },
      koto: {
        listen(fn: typeof publish) {
          publish = fn;
          return () => {};
        },
        async local(intent: Intent) {
          if (intent.kind === "workspaceOptions") {
            workspaceOptionsCalls += 1;
            view = {
              ...view,
              revision: ++view.revision,
              workspaceOptions: {
                projectId: "p1",
                path: "/repo/workspace",
                git: true,
                currentBranch,
                localBranches: ["main", "feat/hono-hello-world"],
                branches: ["main", "feat/hono-hello-world"],
                worktrees: [],
              },
            };
            publish(view);
            return view;
          }
          return view;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Restoring a running session must not replay the send animation.
  const restoredMessage = page.locator("[data-user-message='true']").first();
  await expect(restoredMessage).toBeVisible();
  await expect(restoredMessage).not.toHaveClass(/messageEnter/);

  // 2. Live step peek is open while tool is running, and STAYS open during the inter-tool gap
  const peek = page.locator("[data-step-peek='true']");
  await expect(peek).toBeVisible();
  await expect(page.locator(".branchPicker")).toContainText("main");

  await page.evaluate(() =>
    (
      window as unknown as { kotoTestState: { finishCommandAndSwitchBranch: () => void } }
    ).kotoTestState.finishCommandAndSwitchBranch(),
  );

  // Even though all tools in the group are now "done" (inter-tool planning gap), peek stays open without flapping!
  await expect(peek).toBeVisible();
  await expect(page.getByText("正在规划下一步", { exact: true })).toBeVisible();

  // 3. Branch indicator updates dynamically to feat/hono-hello-world WITHOUT clicking the branch dropdown
  await expect(page.locator(".branchPicker")).toContainText("feat/hono-hello-world");

  // 4. Stream long assistant prose -> peek closes cleanly once prose takes over, viewport stays pinned to bottom
  await page.evaluate(() =>
    (
      window as unknown as { kotoTestState: { streamLongReply: () => void } }
    ).kotoTestState.streamLongReply(),
  );
  await expect(peek).toHaveCount(0);
  const scroller = page.locator(".scroll");
  await expect(scroller).toHaveAttribute("data-caught-up", "true");

  // 5. Complete turn with 6 changed files -> changeSummaryCard mounts AND auto-follow keeps scrolling all the way to bottom
  await page.evaluate(() =>
    (
      window as unknown as { kotoTestState: { finishTurnWithChanges: () => void } }
    ).kotoTestState.finishTurnWithChanges(),
  );
  const changeCard = page.locator(".changeSummaryCard");
  await expect(changeCard).toBeVisible();
  await expect(changeCard).toContainText("6 个文件已更改");
  await expect
    .poll(async () =>
      scroller.evaluate((el) =>
        Math.max(0, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)),
      ),
    )
    .toBeLessThanOrEqual(4);
  await expect(page.locator(".scrollToBottomBtn")).toHaveCount(0);
});

test("M4：完整输入补全（@目录/文件、/命令、$技能）、大段粘贴文本、消息/代码引用与生成中按回车或点击发送均引导当前轮次", async ({
  page,
}) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    let publish: ((next: View) => void) | undefined;
    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "local",
      projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
      projectId: "p1",
      sessionId: "s1",
      session: { title: "输入框验收", cwd: "/repo/koto", branch: "main" },
      composerTarget: { projectId: "p1", sessionId: "s1" },
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [{ id: "m1", name: "Codex 模型" }],
        },
      ],
      strategy: {
        harnessId: "codex",
        model: "m1",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
      },
      turnActive: true,
      queuedTurns: [
        {
          turnId: "q1",
          prompt: "待发消息一",
          createdAt: "2026-12-18T05:00:00.000Z",
        },
        {
          turnId: "q2",
          prompt: "待发消息二",
          createdAt: "2026-12-18T05:00:01.000Z",
        },
      ],
      rows: [
        { id: "u1", seq: 1, kind: "user", text: "请检查路由实现" },
        {
          id: "a1",
          seq: 2,
          kind: "assistant",
          text: "这是路由代码：\n\n```ts\nexport const route = '/api';\n```",
          changes: ["src/router.ts"],
        },
      ],
      detail: "ready",
      pending: false,
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen(fn: (v: View) => void) {
          publish = fn;
          return () => {};
        },
        async complete(query: { kind: string; query: string }) {
          if (query.kind === "file") {
            return [
              { kind: "directory", label: "src/", token: "[src/](src/)", detail: "src/" },
              {
                kind: "file",
                label: "router.ts",
                token: "[router.ts](src/router.ts)",
                detail: "src",
              },
            ];
          }
          if (query.kind === "catalog") {
            return [
              {
                kind: "skill",
                label: "review",
                displayName: "Code Review",
                token: "$review",
                detail: "审查改动",
              },
            ];
          }
          return [{ kind: "command", label: "/compact", token: "/compact", detail: "压缩上下文" }];
        },
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          if (intent.kind === "quoteMessage") {
            view = {
              ...view,
              revision: ++view.revision,
              composer: {
                projectId: "p1",
                sessionId: "s1",
                prompt: view.composer?.prompt ?? "",
                references: [
                  ...(view.composer?.references ?? []),
                  { sessionId: "s1", seq: intent.seq, text: "请检查路由实现" },
                ],
              },
            };
          } else if (intent.kind === "removeReference") {
            view = {
              ...view,
              revision: ++view.revision,
              composer: {
                projectId: "p1",
                sessionId: "s1",
                prompt: view.composer?.prompt ?? "",
                references: (view.composer?.references ?? []).filter((r) => r.seq !== intent.seq),
              },
            };
          }
          publish?.(view);
          return view;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  const input = page.getByRole("textbox", { name: "消息" });

  // 1. @ directory completion, $ skill completion, / command completion
  await input.click();
  await page.keyboard.insertText("@");
  await page.getByRole("option", { name: "src", exact: true }).click();
  await expect(input.locator('[data-chip="src"]')).toHaveAttribute(
    "data-mention-kind",
    "directory",
  );
  await page.keyboard.insertText(" $rev");
  await page.getByRole("option", { name: /Code Review/ }).click();
  await expect(input.locator('[data-chip="Code Review"]')).toHaveAttribute(
    "data-mention-kind",
    "skill",
  );

  // 2. Large pasted text (> 32 KiB) turns into an inline file chip inside the composer
  const bigText = "line-content-".repeat(3000);
  await input.evaluate((node, text) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, cancelable: true, bubbles: true }),
    );
  }, bigText);
  await expect(page.locator("[data-composer-attachments='true']")).toHaveCount(0);
  const pastedChip = input.locator('[data-chip="粘贴的文本-1.txt"]');
  await expect(pastedChip).toBeVisible();
  await expect(pastedChip).toHaveAttribute("data-mention-kind", "file");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(pastedChip).toHaveCount(0);

  // 3. Quote code block & quote user message (inline quote chip directly inside composer, no top bar)
  await page.locator(".codeBlock").first().getByRole("button", { name: /引用/ }).click();
  await expect(input).toContainText("export const route");
  await input.fill("");
  await page.locator(".userBubble").first().hover();
  await page.getByRole("button", { name: "引用此消息" }).click();
  await expect(page.locator("[data-composer-message-refs='true']")).toHaveCount(0);
  const inlineQuoteChip = input.locator("[data-mention-kind='quote']");
  await expect(inlineQuoteChip).toBeVisible();
  await expect(inlineQuoteChip).toContainText("请检查路由实现");
  await expect(input).toBeFocused();
  await input.press("End");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(inlineQuoteChip).toHaveCount(0);

  await expect(page.locator("[data-queue-tray]")).toHaveCount(0);
  for (const prompt of ["回车发送", "点击发送"]) {
    await input.click();
    await input.fill(prompt);
    await expect(page.locator(".composerSendBtn")).toBeEnabled();
    await expect(page.getByRole("button", { name: "立即补充" })).toHaveCount(0);
    if (prompt === "回车发送") await input.press("Enter");
    else await page.locator(".composerSendBtn").click();
    await expect
      .poll(() => calls.find((i) => i.kind === "prompt" && i.prompt === prompt))
      .toMatchObject({ sessionId: "s1", deliveryMode: "steer" });
  }
  expect(calls.some((i) => i.kind === "prompt" && i.deliveryMode === "queue")).toBe(false);
});

test("M4：⌘K 会话搜索支持多字段过滤、分组、离线标记、空态、键盘导航与 ⌘1-9 直达", async ({
  page,
}) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    const view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "m-local",
      projects: [{ id: "p1", name: "Koto", path: "/Users/dev/koto" }],
      projectId: "p1",
      composerTarget: { projectId: "p1" },
      directory: {
        locations: [
          {
            machineId: "m-local",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "Koto", path: "/Users/dev/koto" }],
          },
          {
            machineId: "m-studio",
            machine: "工作室 Mac",
            online: false,
            projects: [{ id: "p2", name: "Tide", path: "/srv/studio/tide" }],
          },
        ],
        items: [
          {
            machineId: "m-local",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/Users/dev/koto",
            path: "/Users/dev/koto",
            sessionId: "s-attn",
            title: "审批发布脚本",
            branch: "feat/release",
            tool: "Codex",
            running: true,
            settled: false,
            attention: true,
            updatedAt: "2026-12-18T05:10:00.000Z",
          },
          {
            machineId: "m-studio",
            machine: "工作室 Mac",
            online: false,
            projectId: "p2",
            project: "Tide",
            projectPath: "/srv/studio/tide",
            path: "/srv/studio/tide-wt",
            sessionId: "s-off",
            title: "修复鉴权中间件",
            branch: "fix/auth-token",
            tool: "Claude",
            running: false,
            settled: false,
            attention: false,
            updatedAt: "2026-12-18T05:05:00.000Z",
          },
          {
            machineId: "m-local",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/Users/dev/koto",
            path: "/Users/dev/koto",
            sessionId: "s-done",
            title: "历史回归清理",
            branch: "main",
            tool: "Antigravity",
            running: false,
            settled: true,
            attention: false,
            updatedAt: "2026-12-18T04:00:00.000Z",
          },
        ],
      },
      rows: [],
      detail: "idle",
      pending: false,
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m1", name: "测试模型" }] }],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: () => () => {},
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
  await expect(page.locator(".navTools [aria-label=搜索会话]")).toBeEnabled();
  await page.keyboard.press("Meta+k");
  const dialog = page.getByRole("dialog", { name: "搜索会话" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("需要关注");
  await expect(dialog).toContainText("进行中");
  await expect(dialog).toContainText("已完成");
  await expect(dialog).toContainText("离线");
  await expect(dialog).toContainText("/srv/studio/tide-wt");

  // Multi-field search: device + branch + tool
  const searchInput = dialog.getByRole("combobox", { name: "搜索会话" });
  await searchInput.fill("工作室 fix/auth Claude");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await expect(dialog.getByRole("option")).toContainText("修复鉴权中间件");

  // Empty state
  await searchInput.fill("根本不存在的关键词");
  await expect(dialog).toContainText("没有匹配的会话");

  // Clear and quick jump with ⌘1
  await searchInput.fill("审批发布");
  await expect(dialog.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Meta+1");
  await expect
    .poll(() => calls.find((i) => i.kind === "openProject" && i.sessionId === "s-attn"))
    .toMatchObject({
      kind: "openProject",
      machineId: "m-local",
      projectId: "p1",
      sessionId: "s-attn",
    });
});

test("M4：非 Git 兼容、Worktree 选择/新建/单独确认删除、权限上限约束与智能体切换交接血缘", async ({
  page,
}) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordIntent", (intent: Intent) => calls.push(intent));
  await page.addInitScript(() => {
    let publish: ((next: View) => void) | undefined;
    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "m1",
      maxRuntimeMode: "approval-required",
      projects: [
        { id: "p-git", name: "Koto", path: "/repo/koto" },
        { id: "p-plain", name: "Notes", path: "/docs/notes" },
      ],
      projectId: "p-git",
      composerTarget: { projectId: "p-git" },
      workspaceOptions: {
        git: true,
        projectId: "p-git",
        path: "/repo/koto",
        currentBranch: "main",
        localBranches: ["main", "develop"],
        branches: ["main", "develop"],
        worktrees: [{ id: "wt-1", branch: "feat/existing", path: "/repo/koto/.wt/existing" }],
      },
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [
              { id: "p-git", name: "Koto", path: "/repo/koto" },
              { id: "p-plain", name: "Notes", path: "/docs/notes" },
            ],
          },
        ],
        items: [],
      },
      rows: [],
      detail: "idle",
      pending: false,
      harnesses: [
        { id: "codex", name: "Codex", models: [{ id: "codex-1", name: "Codex 标准" }] },
        { id: "claude", name: "Claude", models: [{ id: "claude-1", name: "Claude Sonnet" }] },
      ],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 0 };
        },
        listen(fn: (v: View) => void) {
          publish = fn;
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as Window & typeof globalThis & { recordIntent: (i: Intent) => Promise<void> }
          ).recordIntent(intent);
          if (intent.kind === "removeWorktree") {
            view = {
              ...view,
              revision: ++view.revision,
              workspaceOptions: view.workspaceOptions
                ? { ...view.workspaceOptions, worktrees: [] }
                : undefined,
            };
          } else if (intent.kind === "send") {
            view = {
              ...view,
              revision: ++view.revision,
              sessionId: "s-codex",
              session: { title: "Codex 源会话", cwd: "/repo/koto", branch: "main" },
              composerTarget: { projectId: "p-git", sessionId: "s-codex" },
              strategy: {
                harnessId: "codex",
                model: "codex-1",
                runtimeMode: "approval-required",
                levels: [],
                settled: false,
              },
              rows: [{ id: "u1", seq: 1, kind: "user", text: intent.prompt }],
              detail: "ready",
            };
          } else if (intent.kind === "previewHandoff") {
            view = {
              ...view,
              revision: ++view.revision,
              handoffPreview: {
                sourceSessionId: intent.sessionId,
                targetHarnessId: intent.targetHarnessId,
                brief: {
                  sourceSessionId: intent.sessionId,
                  sourceHarnessId: "codex",
                  sourceTitle: "Codex 源会话",
                  sourceProjectId: "p-git",
                  sourceCwd: "/repo/koto",
                  sourceBranch: "main",
                  workspace: {
                    cwd: "/repo/koto",
                    isGitRepository: true,
                    isDirty: false,
                    changedFilesCount: 0,
                  },
                  recentTranscript: [{ role: "user", text: "开始分析架构" }],
                  renderedPrompt: "## 交接摘要\n已完成初步架构分析，请继续实现。",
                  generatedAt: "2026-12-18T05:20:00.000Z",
                },
              },
            };
          } else if (intent.kind === "handoffSession") {
            view = {
              ...view,
              revision: ++view.revision,
              sessionId: "s-claude",
              session: {
                title: "Claude 交接会话",
                cwd: "/repo/koto",
                branch: "main",
                handoffFromSessionId: "s-codex",
                handoffSource: {
                  sessionId: "s-codex",
                  projectId: "p-git",
                  title: "Codex 源会话",
                  harnessId: "codex",
                },
                handoffBrief: view.handoffPreview?.brief,
              },
              composerTarget: { projectId: "p-git", sessionId: "s-claude" },
              strategy: {
                harnessId: "claude",
                model: "claude-1",
                runtimeMode: "approval-required",
                levels: [],
                settled: false,
              },
              rows: [{ id: "a-h", seq: 1, kind: "assistant", text: "已承接上下文继续开发" }],
              detail: "ready",
            };
          }
          publish?.(view);
          return view;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Permission ceiling disables 完全访问 in Settings -> 执行权限
  await page.getByLabel("设置", { exact: true }).click();
  await page.locator("#settings-执行权限").click();
  await expect(page.getByLabel("新会话默认权限")).toContainText("需审批");
  await expect(page.getByRole("dialog")).toContainText("当前设备或项目权限上限为「需审批」");
  await page.keyboard.press("Escape");

  // 2. Standalone Worktree deletion confirmation (via Settings -> 项目 -> 当前项目 Worktree)
  await page.getByLabel("设置", { exact: true }).click();
  await page.locator("#settings-项目").click();
  await page
    .locator("[data-settings-projects='true']")
    .getByRole("button", { name: "移除…" })
    .click();
  const rmDialog = page.locator("[data-remove-worktree-dialog='true']");
  await expect(rmDialog).toBeVisible();
  await expect(rmDialog).toContainText("/repo/koto/.wt/existing");
  await rmDialog.getByRole("checkbox").check();
  const confirmRm = rmDialog.locator("[data-remove-worktree='wt-1']");
  await expect(confirmRm).toHaveAttribute("data-force-remove-worktree", "true");
  await confirmRm.click();
  await expect
    .poll(() => calls.find((i) => i.kind === "removeWorktree"))
    .toMatchObject({
      kind: "removeWorktree",
      projectId: "p-git",
      worktreeId: "wt-1",
      confirmed: true,
      force: true,
    });
  await expect(rmDialog).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "设置" })).toBeHidden();

  // 3. Start Codex session, then switch model to Claude -> opens HarnessSwitchHandoffModal with brief preview!
  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("开始分析架构");
  await input.press("Enter");
  await expect(page.locator(".userBubble")).toContainText("开始分析架构");

  await page.getByLabel("选择模型与思考深度").click();
  await page.getByRole("menuitem", { name: /模型/ }).hover();
  await page.getByRole("menuitemradio", { name: "Claude Sonnet" }).click();

  const handoffDialog = page.locator("[data-handoff-dialog='true']");
  await expect(handoffDialog).toBeVisible();
  await expect(handoffDialog.locator("[data-handoff-preview='true']")).toContainText(
    "已完成初步架构分析，请继续实现",
  );
  await handoffDialog.locator("[data-confirm-handoff='true']").click();

  await expect
    .poll(() => calls.find((i) => i.kind === "handoffSession"))
    .toMatchObject({
      kind: "handoffSession",
      sessionId: "s-codex",
      targetHarnessId: "claude",
      model: "claude-1",
    });

  // 4. Lineage banner visible with expandable brief and source jump link
  const banner = page.locator("[data-handoff-lineage='true']");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Codex 源会话");
  await banner.getByRole("button", { name: "核对交接摘要" }).click();
  await expect(banner.locator("[data-handoff-brief-body='true']")).toContainText(
    "已完成初步架构分析",
  );
  await banner.locator("[data-handoff-jump-source='s-codex']").click();
  await expect
    .poll(() => calls.find((i) => i.kind === "openProject" && i.sessionId === "s-codex"))
    .toMatchObject({ kind: "openProject", sessionId: "s-codex" });
});

test("M4 精修：Grok Bot 侧栏圆钮、精简底栏与 Grok Build 规格设置弹窗（常规/外观/高级/项目/关于）", async ({
  page,
}) => {
  const settingsCalls: unknown[] = [];
  const projectCalls: unknown[] = [];
  await page.exposeFunction("recordSettingsCall", (call: unknown) => settingsCalls.push(call));
  await page.exposeFunction("recordProjectCall", (call: unknown) => projectCalls.push(call));
  await page.addInitScript(() => {
    const view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "m1",
      editor: "system",
      maxRuntimeMode: "approval-required",
      projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
      projectId: "p1",
      sessionId: "s1",
      session: { title: "设置验收", cwd: "/repo/koto", branch: "main" },
      workspaceOptions: {
        git: true,
        projectId: "p1",
        path: "/repo/koto",
        currentBranch: "main",
        localBranches: ["main"],
        branches: ["main"],
        worktrees: [{ id: "wt-1", branch: "feat/ui", path: "/repo/koto/.wt/ui" }],
      },
      hubStatus: "connected",
      localEnrolled: true,
      machines: [
        { machineId: "m1", name: "Studio", local: true, connected: true, hubPresence: "unknown" },
        { machineId: "m2", name: "Laptop", local: false, connected: false, hubPresence: "online" },
      ],
      directory: {
        locations: [
          {
            machineId: "m1",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
          },
        ],
        items: [],
      },
      rows: [{ id: "u1", seq: 1, kind: "user", text: "你好" }],
      detail: "ready",
      pending: false,
      harnesses: [
        { id: "codex", name: "Codex", models: [{ id: "m1", name: "Codex 模型" }] },
        { id: "antigravity", name: "Antigravity", models: [{ id: "ag1", name: "AG 模型" }] },
      ],
      strategy: {
        harnessId: "codex",
        model: "m1",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
      },
    };
    let projectData = {
      machine: {
        machineId: "m1",
        epochId: "ep-1",
        name: "本机",
        localCeiling: "approve-required" as const,
        maxRuntimeMode: "approval-required" as const,
        mindMaxRuntimeMode: "approval-required" as const,
        allowRemoteTerminal: false,
      },
      projects: [
        {
          projectId: "p1",
          name: "Koto",
          rootPath: "/repo/koto",
          updatedAt: "2026-12-18T06:00:00.000Z",
          projectInstructions: "",
          worktreeSetupCommand: "pnpm install",
          allowMainWorkspaceDispatch: false,
          maxRuntimeMode: "approval-required" as const,
          authorizationLevel: "approve-required" as const,
          mindMaxRuntimeMode: "approval-required" as const,
        },
      ],
    };
    Object.assign(window, {
      kotoDevRuntime: {
        getInfo: async () => ({
          mode: "desktop:dev",
          instance: "m4-ui",
          harnessMode: "real",
          workspaceDir: "/repo/koto",
          discoveryHome: "/tmp/koto",
          desktopDataDir: "/tmp/koto-desktop",
          homeUrl: "http://127.0.0.1:4173",
        }),
      },
      koto: {
        async copy(text: string) {
          document.body.dataset.copied = text;
        },
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 0 };
        },
        listen: (publish: (next: View) => void) => {
          const disconnect = () => publish({ ...view, revision: 2, hubStatus: "offline" });
          window.addEventListener("disconnectHub", disconnect);
          return () => window.removeEventListener("disconnectHub", disconnect);
        },
        local: async () => view,
        settings: async (req: unknown) => {
          await (
            window as Window &
              typeof globalThis & { recordSettingsCall: (c: unknown) => Promise<void> }
          ).recordSettingsCall(req);
          return { editor: "cursor" };
        },
        projects: async (req: {
          kind: string;
          machineId: string;
          projectInstructions?: string;
          worktreeSetupCommand?: string;
        }) => {
          await (
            window as Window &
              typeof globalThis & { recordProjectCall: (c: unknown) => Promise<void> }
          ).recordProjectCall(req);
          if (req.machineId === "m2")
            return {
              machine: { ...projectData.machine, machineId: "m2" },
              projects: projectData.projects.map((p) => ({
                ...p,
                projectInstructions: "Remote only",
              })),
            };
          if (req.kind === "instructions" || req.kind === "edit") {
            projectData = {
              ...projectData,
              projects: projectData.projects.map((p) => ({
                ...p,
                updatedAt: new Date().toISOString(),
                projectInstructions: req.projectInstructions ?? p.projectInstructions,
                worktreeSetupCommand: req.worktreeSetupCommand ?? p.worktreeSetupCommand,
              })),
            };
          }
          return projectData;
        },
      },
    });
  });

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. Composer footer has no permission picker or raw path string
  await expect(page.locator(".composerFooter")).toContainText("main");
  await expect(page.locator(".composerFooter")).toContainText("本机");
  await expect(page.locator(".composerFooter")).not.toContainText("/repo/koto");
  await expect(page.locator(".composerFooter [data-permission-picker]")).toHaveCount(0);

  // 2. Grok Bot elevated circle buttons in sidebar header
  const searchBtn = page.locator(".navTools button[aria-label='搜索会话']");
  await expect(searchBtn).toHaveCSS("width", "36px");
  await expect(searchBtn).toHaveCSS("height", "36px");
  await expect(searchBtn).toHaveCSS("border-radius", "9999px");

  // 3. Settings modal matches Grok Build dimensions (900x700), 216px nav, 14px tab font & 400/500 weights
  await page.getByLabel("设置", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box?.width).toBeCloseTo(900, 0);
  expect(box?.height).toBeCloseTo(700, 0);
  const navBox = await dialog.locator("nav[aria-label='设置分类']").boundingBox();
  expect(navBox?.width).toBeCloseTo(216, 0);

  const generalTab = dialog.locator("#settings-常规");
  const appearanceTab = dialog.locator("#settings-外观");
  await expect(generalTab).toHaveAttribute("aria-current", "true");
  const tabInsets = await generalTab.evaluate((tab) => {
    const nav = tab.closest("nav");
    if (!nav) throw Error("Missing settings navigation");
    const rect = tab.getBoundingClientRect();
    const box = nav.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(nav).borderRightWidth);
    return [rect.left - box.left, box.right - rect.right - border];
  });
  expect(tabInsets).toEqual([10, 10]);
  await expect(generalTab).toHaveCSS("font-size", "14px");
  await expect(generalTab).toHaveCSS("font-weight", "600");
  await expect(appearanceTab).toHaveCSS("font-size", "14px");
  await expect(appearanceTab).toHaveCSS("font-weight", "500");
  await expect(dialog.locator("h4").first()).toHaveCSS("font-weight", "500");

  // 4. 常规 tab: horizontal external editor selector updates via bridge.settings with data-settings-action
  const editorTrigger = dialog
    .locator("[data-editor-picker='true']")
    .getByRole("combobox", { name: "默认编辑器" });
  await expect(editorTrigger).toContainText("系统默认");
  await editorTrigger.click();
  const cursorOption = page.getByRole("option", { name: "Cursor" });
  await expectMenuInsets(cursorOption);
  await expect(cursorOption).toHaveAttribute("data-settings-action", '["local","editor"]');
  await cursorOption.click();
  await expect(editorTrigger).toContainText("Cursor");
  await expect
    .poll(() => settingsCalls.find((c) => (c as { kind?: string }).kind === "editor"))
    .toMatchObject({ kind: "editor", targetKey: "local", editor: "cursor" });

  // 5. 外观 tab: no per-row 重置 buttons, real conversation style in 实时预览 (right user bubble + bubbleless assistant)
  await page.locator("#settings-执行权限").click();
  const currentMode = dialog
    .locator('[data-setting-id="permissions-current"]')
    .getByRole("combobox");
  await expect(currentMode.locator("svg")).toHaveCount(1);
  await currentMode.click();
  const selectedMode = page.locator('[role="option"][data-state="checked"]');
  await expectMenuInsets(selectedMode);
  await expect(selectedMode).toHaveCSS("font-weight", "400");
  await expect(selectedMode.locator("svg")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await appearanceTab.click();
  await dialog.getByRole("combobox", { name: "主题" }).click();
  await expectMenuInsets(page.getByRole("option", { name: "深色" }));
  await page.keyboard.press("Escape");
  await expect(dialog.getByText("实时预览")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "重置", exact: true })).toHaveCount(0);
  const sampleBox = await dialog.locator(".sample").boundingBox();
  const userBubbleBox = await dialog.locator(".sampleUserBubble").boundingBox();
  expect(sampleBox && userBubbleBox).toBeTruthy();
  if (sampleBox && userBubbleBox) {
    // Right-aligned user bubble ends near the right side of the preview card
    expect(userBubbleBox.x + userBubbleBox.width).toBeGreaterThan(
      sampleBox.x + sampleBox.width * 0.75,
    );
  }
  await expect(dialog.locator(".sampleAssistant")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  const msgSizeInput = dialog.getByLabel("消息字号", { exact: true });
  await msgSizeInput.fill("17");
  await msgSizeInput.blur();

  await expect(dialog.locator("#settings-对话")).toHaveCount(0);
  await expect(dialog.getByText("宽对话")).toBeVisible();
  await dialog.locator("#wide-chat").click();
  await expect(dialog.locator("#wide-chat")).toHaveAttribute("aria-checked", "true");

  // 7. 项目 tab: one 添加项目文件夹 button, manages Worktree setup script, shows Worktrees
  await dialog.locator("#settings-项目").click();
  const projectsPane = dialog.locator("[data-settings-projects='true']");
  await expect(projectsPane.getByRole("button", { name: /添加项目文件夹/ })).toBeVisible();
  await expect(projectsPane).toContainText("Koto");
  await expect(projectsPane).toContainText("/repo/koto");
  await expect(projectsPane).toContainText("feat/ui");
  await projectsPane.getByRole("button", { name: "管理项目 Koto" }).click();
  await expect(projectsPane.getByRole("tab", { name: "Studio（本机）" })).toBeVisible();

  const setupInput = projectsPane.getByLabel("Koto Worktree 初始化脚本");
  await expect(setupInput).toHaveValue("pnpm install");
  await setupInput.fill("pnpm install --frozen-lockfile");
  const instructions = projectsPane.getByLabel("Koto 项目提示词");
  await instructions.fill("  行一");
  await instructions.press("Enter");
  await instructions.pressSequentially("行二  ");
  const edits = () =>
    projectCalls.filter((c) => ["edit", "instructions"].includes((c as { kind: string }).kind));
  expect(edits()).toHaveLength(0);
  await instructions.blur();
  await expect
    .poll(edits)
    .toMatchObject([{ kind: "instructions", projectInstructions: "  行一\n行二  " }]);
  await expect(setupInput).toHaveValue("pnpm install --frozen-lockfile");
  const saveSetupBtn = projectsPane.getByRole("button", { name: "保存项目", exact: true });
  await expect(saveSetupBtn).toHaveAttribute("data-projects-action", /"kind":"edit"/);
  await saveSetupBtn.click();
  await expect
    .poll(() => edits()[1])
    .toMatchObject({
      kind: "edit",
      projectId: "p1",
      worktreeSetupCommand: "pnpm install --frozen-lockfile",
    });
  expect(edits()).toHaveLength(2);

  for (const [name, value] of [
    ["Laptop", "Remote only"],
    ["Studio（本机）", "  行一\n行二  "],
  ] as const) {
    await projectsPane.getByRole("tab", { name }).click();
    await projectsPane.getByRole("button", { name: "管理项目 Koto" }).click();
    await expect(projectsPane.getByLabel("Koto 项目提示词")).toHaveValue(value);
  }
  await dialog.locator("#settings-服务连接").click();
  const graph = dialog.getByRole("group", { name: "Hub 连接图" });
  await expect(graph).toContainText("Studio（本机）状态未知");
  await expect(graph).toContainText("Laptop在线");
  await expect(graph.locator(".hubBeam")).toHaveCount(1);
  await graph.screenshot({ path: test.info().outputPath("hub.png") });
  await page.evaluate(() => window.dispatchEvent(new Event("disconnectHub")));
  await expect(graph).toContainText("Laptop状态未知");
  await expect(graph.locator(".hubBeam")).toHaveCount(0);
  await expect(dialog.getByText("Hub 已断开", { exact: true })).toBeVisible();
  // 8. 版本和诊断操作同页，设备与工具统计只在诊断内容里。
  await dialog.locator("#settings-关于").click();
  const aboutPane = dialog.locator("[data-settings-about='true']");
  await expect(aboutPane).toContainText("Koto Desktop");
  const version = aboutPane.getByRole("button", { name: "复制版本信息" });
  await expect(version).toHaveText(/\d+\.\d+\.\d+ · [0-9a-f]{7,}/);
  await version.hover();
  await expect(version).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(version).toHaveCSS("padding-left", "0px");
  await version.click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", await version.innerText());
  await expect(aboutPane).not.toContainText("后台服务已连接");
  expect(await page.getByText("已复制版本信息").count()).toBe(0);
  await aboutPane.getByRole("button", { name: "复制诊断信息" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", /协议版本:.+后台服务: 已连接/s);
  expect(await page.getByText("已复制诊断信息").count()).toBe(0);
  await expect(aboutPane).not.toContainText("隔离开发模式（实例：m4-ui · 真实智能体）");
  await expect(aboutPane).not.toContainText("2 个（Codex、Antigravity）");

  // 9. Settings search: lists Tab › Group › Item, supports Escape clear without closing modal,
  //    and ArrowDown/Enter jumps to target, restores tabs + empty input, and highlights target row
  const searchInput = dialog.getByLabel("搜索设置");
  await searchInput.fill("字号");
  await expect(dialog.getByRole("listbox", { name: "设置搜索结果" })).toBeVisible();
  await searchInput.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(searchInput).toHaveValue("");
  await expect(dialog.locator("#settings-常规")).toBeVisible();

  await searchInput.fill("诊断");
  const diagOption = dialog.getByRole("option", { name: /关于.*诊断.*诊断摘要/ });
  await expect(diagOption).toBeVisible();
  await searchInput.press("Enter");
  await expect(searchInput).toHaveValue("");
  await expect(dialog.locator("#settings-关于")).toHaveAttribute("aria-current", "true");
  await expect(dialog.locator("[data-setting-id='about-diagnostics']")).toHaveAttribute(
    "data-setting-highlighted",
    "true",
  );
});

test("M5：编码工作台文件树、检索、全文阅读、HTML 隔离预览、479/480px 响应与引用回输入框", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layoutSaves: unknown[] = [];
  const fileCalls: unknown[] = [];
  await page.exposeFunction("recordLayoutSave", (layout: unknown) => layoutSaves.push(layout));
  await page.exposeFunction("recordFileCall", (req: unknown) => fileCalls.push(req));

  await page.addInitScript(() => {
    const scope = "a".repeat(64);
    let listener: ((v: View) => void) | undefined;
    let layout = {
      sidebar: { size: 268, mode: "split" as const },
      right: { size: 480, mode: "collapsed" as const },
      pinned: [] as string[],
      selected: null as string | null,
    };
    const tree: Record<string, { name: string; directory: boolean }[]> = {
      ".": [
        { name: "src", directory: true },
        { name: "docs", directory: true },
        { name: "README.md", directory: false },
      ],
      src: [
        { name: "app.ts", directory: false },
        { name: "chart", directory: true },
        { name: "cache", directory: true },
      ],
      "src/chart": [
        { name: "index.ts", directory: false },
        { name: "control-socket.vectors.json", directory: false },
      ],
      "src/cache": [{ name: "index.ts", directory: false }],
      docs: [{ name: "guide.md", directory: false }],
    };
    const contents: Record<string, string> = {
      "src/app.ts": Array.from(
        { length: 30 },
        (_, i) => `export const line${i + 1} = ${i + 1};`,
      ).join("\n"),
      "src/chart/control-socket.vectors.json": "{}",
      "src/chart/index.ts": "export function renderChart() {\n  return 'ChartNeedle';\n}\n",
      "src/cache/index.ts": "export function readCache() {\n  return 'cache-ok';\n}\n",
      "docs/guide.md": "# 工作台指南\n\n这是 Markdown 预览正文。\n",
      "README.md": "# Koto\n",
    };

    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "local",
      projectId: "p1",
      sessionId: "s-m5",
      detail: "ready",
      pending: false,
      editor: "vscode",
      projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
      session: { title: "M5 文件工作台", cwd: "/repo/koto", branch: "feat/m5" },
      composerTarget: { projectId: "p1", sessionId: "s-m5" },
      directory: {
        items: [
          {
            machineId: "local",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/repo/koto",
            sessionId: "s-m5",
            title: "M5 文件工作台",
            path: "/repo/koto",
            branch: "feat/m5",
            tool: "codex",
            settled: false,
            updatedAt: "2026-12-18T10:00:00Z",
          },
        ],
        locations: [
          {
            machineId: "local",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
          },
        ],
      },
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
      },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "gpt-5", name: "GPT-5" }] }],
      rows: [
        { id: "r1", seq: 1, kind: "user", text: "给我看入口文件和 HTML 示例" },
        {
          id: "r2",
          seq: 2,
          kind: "assistant",
          text: "请检查 [src/app.ts:12](file:src/app.ts:12)。\n\n```html\n<title>交互卡片</title><button onclick=\"document.body.dataset.clicked='yes'\">点我</button>\n```",
        },
      ],
      workbench: { scope, layout },
      terminals: { dock: "right", collapsed: true, items: [] },
    };

    const emit = () => {
      view = { ...view, revision: view.revision + 1, workbench: { scope, layout } };
      listener?.(view);
    };

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real", instance: "m5-ui" }) },
      koto: {
        listen(fn: (v: View) => void) {
          listener = fn;
          return () => {};
        },
        async local(intent: Intent) {
          if (intent.kind === "layout") {
            layout = intent.layout as typeof layout;
            await (
              window as unknown as { recordLayoutSave: (l: unknown) => Promise<void> }
            ).recordLayoutSave(layout);
            emit();
          }
          return view;
        },
        async files(req: { kind: string; path?: string; query?: string; mode?: string }) {
          await (
            window as unknown as { recordFileCall: (r: unknown) => Promise<void> }
          ).recordFileCall(req);
          if (req.kind === "list") {
            return { kind: "list", entries: tree[req.path ?? "."] ?? [] };
          }
          if (req.kind === "search") {
            const q = req.query ?? "";
            const matches = Object.entries(contents).flatMap(([p, text]) => {
              if (req.mode === "name") {
                return p.toLowerCase().includes(q.toLowerCase()) ? [{ path: p }] : [];
              }
              const idx = text.indexOf(q);
              if (idx < 0) return [];
              const line = text.slice(0, idx).split("\n").length;
              return [{ path: p, line, text: text.split("\n")[line - 1] ?? "" }];
            });
            return { kind: "search", matches, truncated: false };
          }
          if (req.kind === "read" && req.path) {
            const text = contents[req.path];
            if (text === undefined) return { kind: "error", message: "文件不存在" };
            return {
              kind: "read",
              document: {
                kind: "text",
                path: req.path,
                revision: `rev-${req.path}`,
                byteLength: new TextEncoder().encode(text).byteLength,
                text,
              },
            };
          }
          return { kind: "cancelled" };
        },
        async system() {
          return {};
        },
        onSystem() {
          return () => {};
        },
        async terminal() {
          return [];
        },
        onTerminal() {
          return () => {};
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".desktop[data-connected]")).toBeVisible();

  // Seed existing composer draft to verify quoting preserves existing draft
  const composerBox = page.locator(".composer [role='textbox']").first();
  await composerBox.click();
  await page.keyboard.type("已有草稿内容");

  await page.keyboard.press("ArrowLeft");
  const fileLink = page.getByRole("button", { name: /src\/app\.ts:12/ });
  const addFile = async () => {
    await fileLink.click({ button: "right" });
    await page.getByRole("menuitem", { name: "添加到对话" }).click();
    await expect(composerBox).toBeFocused();
  };
  await addFile();
  await page.keyboard.type("!");
  expect(await composerBox.textContent()).toBe("已有草稿内app.ts!容");

  await composerBox.fill("");
  await addFile();
  await addFile();
  await page.keyboard.type("!");
  await expect(composerBox.locator("[data-chip]")).toHaveCount(2);
  expect(await composerBox.textContent()).toBe("app.tsapp.ts!");
  await expect(composerBox.locator("p")).toHaveCount(1);
  await expect(composerBox.locator("br")).toHaveCount(0);
  await composerBox.fill("已有草稿内容");

  // 1. Open workbench via top-right toggle button and verify 5:4 empty cards
  const toggleBtn = page.getByRole("button", { name: "工作台", exact: true });
  await expect(toggleBtn).toBeEnabled();
  await toggleBtn.click();
  await expect(page.locator("[data-workbench-empty='true']")).toBeVisible();

  // 2. Open Files tab via empty card, expand src/chart & src/cache, verify ephemeral preview vs pinned disambiguation
  await page.locator(".wbEmptyCard", { hasText: "文件" }).click();
  const srcBtn = page.locator("[data-wb-tree-path='src']");
  await expect(srcBtn).toBeVisible();
  await srcBtn.click();
  await page.locator("[data-wb-tree-path='src/chart']").click();
  await page.locator("[data-wb-tree-path='src/cache']").click();

  // Single click opens italic ephemeral preview (not in pinned)
  await page.locator("[data-wb-tree-path='src/chart/index.ts']").click();
  const previewTab = page.locator("[data-wb-tab-preview='true']");
  await expect(previewTab).toBeVisible();
  await expect(previewTab).toContainText("index.ts");

  // Double-click pins tab; double-click cache/index.ts disambiguates both tabs
  await previewTab.dblclick();
  await expect(page.locator("[data-wb-tab-preview='true']")).toHaveCount(0);
  await page.locator("[data-wb-tree-path='src/cache/index.ts']").dblclick();
  await expect(page.locator(".wbTabLabelSecondary", { hasText: "chart" })).toBeVisible();
  await expect(page.locator(".wbTabLabelSecondary", { hasText: "cache" })).toBeVisible();

  // A deep path must leave the tree toggle reachable even at the minimum width.
  await page.locator("[data-wb-tree-path='src/chart/control-socket.vectors.json']").click();
  const toolbar = page.getByRole("toolbar", { name: "文件工具栏" });
  await toolbar.evaluate((node) => {
    node.style.width = "340px";
  });
  await expect(toolbar.getByRole("button", { name: "查找" })).toBeHidden();
  await expect(toolbar.locator(".wbBreadcrumbCurrent")).toHaveText("control-socket.vectors.json");
  expect(await toolbar.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await toolbar.getByRole("button", { name: "上级目录" }).click();
  await expect(page.getByRole("menuitem", { name: "chart" })).toBeVisible();
  await page.keyboard.press("Escape");
  await toolbar.getByRole("button", { name: "文件选项" }).click();
  await page.getByRole("menuitem", { name: /在文件中查找/ }).click();
  const find = page.getByRole("searchbox", { name: "在文件中查找" });
  await expect(find).toBeFocused();
  await find.press("Escape");
  await toolbar.evaluate((node) => {
    node.style.removeProperty("width");
  });
  await expect(toolbar.getByRole("button", { name: "查找" })).toBeVisible();

  // 3. Case-sensitive content search in file launcher jumps to src/chart/index.ts (right tree stays clean without a search header)
  await expect(
    page.locator("aside[aria-label='项目文件目录'] input:not([type='range'])"),
  ).toHaveCount(0);
  await page.locator("[data-wb-add-trigger='true']").click();
  await page.getByRole("menuitem", { name: /文件/ }).click();
  await page.locator("[data-file-launcher='true'] .wbModePill button", { hasText: "内容" }).click();
  await page.getByLabel("按内容搜索（区分大小写）").fill("ChartNeedle");
  await expect(page.locator("[data-wb-search-match='src/chart/index.ts']")).toBeVisible();
  await page.getByLabel("清空搜索").click();

  // 4. Open docs/guide.md -> verify Markdown preview renders & toggles to source
  await page.locator("[data-wb-tree-path='docs']").click();
  await page.locator("[data-wb-tree-path='docs/guide.md']").dblclick();
  await expect(page.locator("[data-file-preview]")).toContainText("这是 Markdown 预览正文");
  await page.locator(".wbFileToolbar .wbModePill button", { hasText: "源码" }).click();
  await expect(page.locator("[data-file-preview]")).toHaveCount(0);

  // 5. File ... menu -> 添加到对话 preserves existing composer draft
  await page.locator("[data-wb-file-menu='true']").click();
  await page.getByRole("menuitem", { name: "添加到对话" }).click();
  await expect(composerBox).toContainText("已有草稿内容");
  await expect(composerBox).toContainText("docs/guide.md");

  // 6. Transcript file link opens src/app.ts in workbench; HTML code block opens isolated sandbox tab
  await page.getByRole("button", { name: /src\/app\.ts:12/ }).click();
  await expect(page.locator("[data-wb-file-path='src/app.ts']")).toBeVisible();

  await expect(page.getByText("export const line12 = 12;", { exact: true })).toBeVisible();
  await page.locator("[data-wb-file-menu='true']").click();
  await page.getByRole("menuitem", { name: "转到行…" }).click();
  await expect(page.getByLabel("指定行号")).toHaveValue("12");
  await page.getByLabel("指定行号").press("Escape");

  await page.getByRole("button", { name: "预览 HTML" }).click();
  const sandboxFrame = page.locator("iframe[sandbox='allow-scripts']");
  await expect(sandboxFrame).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(sandboxFrame).toHaveCount(0);

  // 7. Resize workbench to 479px -> overlay tree mode; 480px+ -> docked tree mode
  await page.locator("[data-wb-tab-kind='file']").first().click();
  const treeEl = page.locator("aside[aria-label='项目文件目录']");
  await expect(treeEl).toHaveAttribute("data-file-tree-mode", "docked");
  // Shrink viewport so workbench width becomes < 480
  await page.setViewportSize({ width: 1020, height: 900 });
  await expect(treeEl).toHaveAttribute("data-file-tree-mode", "overlay");
  expect(layoutSaves.length).toBeGreaterThan(0);
  expect(fileCalls.length).toBeGreaterThan(0);
});

test("M5：变更审阅范围与只读分支禁写、Git 暂存/丢弃确认/提交、右侧多终端切换与批关保活、终端 Esc 不误关", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const diffCalls: unknown[] = [];
  const terminalCalls: unknown[] = [];
  await page.exposeFunction("recordDiffCall", (req: unknown) => diffCalls.push(req));
  await page.exposeFunction("recordTerminalCall", (req: unknown) => terminalCalls.push(req));

  await page.addInitScript(() => {
    const scope = "b".repeat(64);
    let listener: ((v: View) => void) | undefined;
    let layout = {
      sidebar: { size: 268, mode: "split" as const },
      right: { size: 540, mode: "collapsed" as const },
      pinned: [] as string[],
      selected: null as string | null,
    };
    let terminals: {
      dock: "right";
      collapsed: boolean;
      activeId?: string;
      items: { id: string; cols: number; rows: number; status: "live" }[];
    } = {
      dock: "right",
      collapsed: true,
      items: [],
    };
    let nextTerm = 1;
    let fileStaged = false;
    let reviewSeq = 1;

    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "local",
      projectId: "p1",
      sessionId: "s-diff-term",
      detail: "ready",
      pending: false,
      projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
      session: { title: "M5 差异与终端", cwd: "/repo/koto", branch: "feat/wb" },
      composerTarget: { projectId: "p1", sessionId: "s-diff-term" },
      directory: {
        items: [
          {
            machineId: "local",
            machine: "本机",
            online: true,
            projectId: "p1",
            project: "Koto",
            projectPath: "/repo/koto",
            sessionId: "s-diff-term",
            title: "M5 差异与终端",
            path: "/repo/koto",
            branch: "feat/wb",
            tool: "codex",
            settled: false,
            updatedAt: "2026-12-18T10:00:00Z",
          },
        ],
        locations: [
          {
            machineId: "local",
            machine: "本机",
            online: true,
            projects: [{ id: "p1", name: "Koto", path: "/repo/koto" }],
          },
        ],
      },
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
      },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "gpt-5", name: "GPT-5" }] }],
      rows: [{ id: "r1", seq: 1, kind: "user", text: "检查 diff 和终端" }],
      workbench: { scope, layout },
      terminals,
    };

    const emit = () => {
      const nextTerminals = {
        dock: terminals.dock,
        collapsed: terminals.collapsed,
        ...(terminals.activeId ? { activeId: terminals.activeId } : {}),
        items: [...terminals.items],
      };
      view = {
        ...view,
        revision: view.revision + 1,
        workbench: { scope, layout },
        terminals: nextTerminals,
      };
      listener?.(view);
    };

    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real", instance: "m5-ui" }) },
      koto: {
        listen(fn: (v: View) => void) {
          listener = fn;
          return () => {};
        },
        async local(intent: Intent) {
          if (intent.kind === "layout") {
            layout = intent.layout as typeof layout;
            emit();
          }
          return view;
        },
        async files(req: { kind: string }) {
          if (req.kind === "list")
            return { kind: "list", entries: [{ name: "a.ts", directory: false }] };
          if (req.kind === "read") {
            return {
              kind: "read",
              document: {
                kind: "text",
                path: "a.ts",
                revision: "r1",
                byteLength: 10,
                text: "const x=1;",
              },
            };
          }
          return { kind: "search", matches: [], truncated: false };
        },
        async diff(req: {
          kind: string;
          baseRef?: string;
          path?: string;
          range?: "all" | "staged" | "unstaged";
          action?: string;
          reviewId?: string;
        }) {
          await (
            window as unknown as { recordDiffCall: (r: unknown) => Promise<void> }
          ).recordDiffCall(req);
          if (req.kind === "summary") {
            const compare = Boolean(req.baseRef);
            const reviewId = `rev-${reviewSeq++}`;
            return {
              kind: "summary",
              reviewId,
              summary: {
                sessionId: "s-diff-term",
                isGitRepository: true,
                cwd: "/repo/koto",
                branch: "feat/wb",
                baseRef: req.baseRef,
                workspaceVersion: compare ? "compare-v1" : `git-review-v2:${"a".repeat(64)}`,
                diffHash: "sum-hash-1",
                branchRefs: ["refs/heads/main"],
                stagedCount: fileStaged ? 1 : 0,
                unstagedCount: fileStaged ? 0 : 1,
                totalAdditions: 1,
                totalDeletions: 1,
                files: [
                  {
                    path: "src/app.ts",
                    status: "modified",
                    staged: fileStaged,
                    unstaged: !fileStaged,
                    additions: 1,
                    deletions: 1,
                    diffHash: "h-all-1",
                    stagedHash: fileStaged ? "h-staged-1" : undefined,
                    unstagedHash: fileStaged ? undefined : "h-unstaged-1",
                    actionVersion: "av-1",
                  },
                ],
              },
            };
          }
          if (req.kind === "patch") {
            const range = req.range ?? "all";
            const hash =
              range === "staged" ? "h-staged-1" : range === "unstaged" ? "h-unstaged-1" : "h-all-1";
            return {
              kind: "patch",
              patch: {
                sessionId: "s-diff-term",
                path: req.path ?? "src/app.ts",
                scope: range,
                diffHash: hash,
                patch:
                  "diff --git a/src/app.ts b/src/app.ts\nindex 1111111..2222222 100644\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-export const v = 1;\n+export const v = 2;\n",
                isBinary: false,
                truncated: false,
                additions: 1,
                deletions: 1,
              },
            };
          }
          if (req.kind === "validate") return { kind: "validated" };
          if (req.kind === "file") {
            if (req.action === "discard")
              return { kind: "error", message: "文件已经更改，请重新检查。" };
            if (req.action === "stage") fileStaged = true;
            if (req.action === "unstage") fileStaged = false;
            return { kind: "closed" };
          }
          if (req.kind === "commit" || req.kind === "close") return { kind: "closed" };
          return { kind: "closed" };
        },
        async terminal(req: { kind: string; id?: string }) {
          await (
            window as unknown as { recordTerminalCall: (r: unknown) => Promise<void> }
          ).recordTerminalCall(req);
          if (req.kind === "open" || (req.kind === "toggle" && terminals.items.length === 0)) {
            const id = `pty-${nextTerm++}`;
            terminals = {
              dock: "right",
              collapsed: false,
              activeId: id,
              items: [...terminals.items, { id, cols: 80, rows: 24, status: "live" }],
            };
            emit();
          } else if (req.kind === "select" && req.id) {
            terminals = { ...terminals, collapsed: false, activeId: req.id };
            emit();
          } else if (req.kind === "close" && req.id) {
            const remaining = terminals.items.filter((i) => i.id !== req.id);
            const nextActive = remaining[0]?.id;
            terminals = {
              dock: terminals.dock,
              collapsed: terminals.collapsed,
              ...(nextActive ? { activeId: nextActive } : {}),
              items: remaining,
            };
            emit();
          } else if (req.kind === "scripts") {
            return [
              { id: "sc-1", name: "test", command: "pnpm test", directory: "", custom: false },
            ];
          }
          return [];
        },
        onTerminal() {
          return () => {};
        },
        async system() {
          return {};
        },
        onSystem() {
          return () => {};
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".desktop[data-connected]")).toBeVisible();

  // 1. Open Diff tab via ⇧⌘D shortcut
  await page.keyboard.press("Meta+Shift+D");
  await expect(page.locator("[data-wb-diff-root='true']")).toBeVisible();
  const stageCheckbox = page
    .locator("[data-diff-file-header='true']")
    .getByRole("button", { name: "暂存", exact: true });
  await expect(stageCheckbox).toBeVisible();
  await expect(stageCheckbox).toHaveAttribute("data-git-action", /"file","src\/app\.ts","stage"/);

  // 2. Stage file -> triggers bridge.diff({ kind: "file", action: "stage" })
  await stageCheckbox.click();
  await expect
    .poll(() => diffCalls.find((c) => (c as { action?: string }).action === "stage"))
    .toBeTruthy();

  // 3. Discard confirmation dialog requires explicit confirmation with data-git-action
  await page.getByRole("button", { name: "丢弃更改…" }).click();
  const confirmDiscard = page.getByRole("button", { name: "确认丢弃", exact: true });
  await expect(confirmDiscard).toHaveAttribute(
    "data-git-action",
    /"file","src\/app\.ts","discard"/,
  );
  await confirmDiscard.click();
  await expect
    .poll(() => diffCalls.find((c) => (c as { action?: string }).action === "discard"))
    .toMatchObject({ kind: "file", action: "discard", confirmed: true });

  const failure = page.getByRole("region", { name: "通知提示" }).getByRole("alert");
  await expect(failure).toHaveText("文件已经更改，请重新检查。");
  await failure.getByRole("button", { name: "关闭提示" }).click();
  await expect(page.getByText("文件已经更改，请重新检查。")).toHaveCount(0);
  // 4. Switch to read-only branch comparison -> write buttons must disappear!
  await page.getByRole("button", { name: "比较分支" }).click();
  await page.getByRole("menuitem", { name: /main/ }).click();
  await expect(
    page.locator("[data-wb-diff-root='true']").getByRole("button", { name: "丢弃更改…" }),
  ).toHaveCount(0);
  await expect(
    page.locator("[data-wb-diff-root='true']").getByRole("button", { name: /暂存/ }),
  ).toHaveCount(0);

  // 5. Open two right-panel terminals via + menu, verify cwd & Run Actions, verify Esc in terminal doesn't close workbench
  await page.locator("[data-wb-add-trigger='true']").click();
  await page.getByRole("menuitem", { name: /终端/ }).click();
  await expect(page.locator("[data-wb-terminal-root='true']")).toBeVisible();
  await expect(page.locator("[data-terminal-cwd='/repo/koto']")).toBeVisible();

  await page.locator("[data-wb-add-trigger='true']").click();
  await page.getByRole("menuitem", { name: /终端/ }).click();
  await expect(page.locator("[data-wb-tab-kind='terminal']")).toHaveCount(2);

  // Run Actions popover loads project scripts
  await page.getByRole("button", { name: "运行操作" }).click();
  await expect(page.getByRole("button", { name: "运行 test" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Pressing Escape while focus is inside xterm terminal viewport must NOT close workbench
  const termHelper = page
    .locator("[data-terminal-viewport] textarea.xterm-helper-textarea")
    .first();
  if (await termHelper.count()) {
    await termHelper.focus();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-wb-terminal-root='true']")).toBeVisible();
  }

  // Batch close "关闭全部" on diff tab closes diff while preserving BOTH live terminals!
  await page.locator("[data-wb-tab-kind='diff']").click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭全部" }).click();
  await expect(page.locator("[data-wb-tab-kind='diff']")).toHaveCount(0);
  await expect(page.locator("[data-wb-tab-kind='terminal']")).toHaveCount(2);
  expect(terminalCalls.some((c) => (c as { kind?: string }).kind === "open")).toBe(true);
});

test("M6：首次引导、完整设置（常规/浏览器/服务排空/命令链接/系统授权/快捷键/服务连接）与深链守卫", async ({
  page,
}) => {
  const localCalls: unknown[] = [];
  const settingsCalls: unknown[] = [];
  const systemCalls: unknown[] = [];
  await page.exposeFunction("recordM6Local", (req: unknown) => {
    localCalls.push(req);
  });
  await page.exposeFunction("recordM6Settings", (req: unknown) => {
    settingsCalls.push(req);
  });
  await page.exposeFunction("recordM6System", (req: unknown) => {
    systemCalls.push(req);
  });

  await page.addInitScript(() => {
    let revision = 1;
    let needsSetup = true;
    let mode: "embedded" | "cli" | "remote" = "embedded";
    let browserId = "";
    let linkState: "absent" | "installed" | "conflict" = "absent";
    let disk: "denied" | "granted" = "denied";
    let activeMachineId = "m-local";
    let activeProjectId = "p-1";
    let activeSessionId: string | undefined = "s-1";
    let drainResolver: ((v: { service: { ok: boolean; message: string } }) => void) | null = null;
    const listeners = new Set<(v: unknown) => void>();
    const sysListeners = new Set<(e: unknown) => void>();

    function makeView() {
      return {
        revision: ++revision,
        connected: mode !== "remote",
        remote: mode === "remote",
        needsSetup,
        mode,
        hubStatus: "connected",
        installationPath: "/Applications/KotoMac.app",
        targetKey: `tk-m6-${mode}`,
        machineId: activeMachineId,
        projectId: activeProjectId,
        sessionId: activeSessionId,
        detail: "ready",
        editor: "vscode",
        assistantName: "小琴",
        machines: [
          { machineId: "m-local", name: "本机", local: true, connected: true },
          { machineId: "m-remote", name: "Mac Studio", local: false, connected: true },
        ],
        projects: [
          { id: "p-1", name: "Koto", path: "/workspace/koto" },
          { id: "p-2", name: "Demo", path: "/workspace/demo" },
        ],
        harnesses: [
          {
            id: "codex",
            name: "Codex",
            status: "ready",
            enabled: true,
            defaultModel: "gpt-5.3-codex",
            models: [{ id: "gpt-5.3-codex", name: "gpt-5.3-codex", levels: [] }],
          },
        ],
        session: activeSessionId
          ? {
              sessionId: activeSessionId,
              title: activeSessionId === "s-2" ? "深链目标会话" : "日常联调",
              cwd: activeProjectId === "p-2" ? "/workspace/demo" : "/workspace/koto",
            }
          : undefined,
        rows: [],
        directory: {
          locations: [
            {
              machineId: "m-local",
              machine: "本机",
              online: true,
              projects: [
                { id: "p-1", name: "Koto", path: "/workspace/koto" },
                { id: "p-2", name: "Demo", path: "/workspace/demo" },
              ],
            },
          ],
          items: [
            {
              machineId: "m-local",
              machine: "本机",
              projectId: "p-1",
              project: "Koto",
              sessionId: "s-1",
              title: "日常联调",
              tool: "codex",
              group: "active",
              online: true,
            },
            {
              machineId: "m-local",
              machine: "本机",
              projectId: "p-2",
              project: "Demo",
              sessionId: "s-2",
              title: "深链目标会话",
              tool: "codex",
              group: "active",
              online: true,
            },
          ],
        },
      };
    }

    function emit() {
      const next = makeView();
      for (const fn of listeners) fn(next);
      return next;
    }

    (window as unknown as { __emitSystem?: (e: unknown) => void }).__emitSystem = (event) => {
      for (const fn of sysListeners) fn(event);
    };

    Object.assign(window, {
      kotoDevRuntime: {
        getInfo: () => Promise.reject(new Error("simulate-daily-instance")),
      },
      koto: {
        listen(fn: (v: unknown) => void) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        async readStatus() {
          return { service: "enabled", disk, browserCount: 2 };
        },
        async local(intent: {
          kind: string;
          mode?: "embedded" | "cli" | "remote";
          machineId?: string;
          projectId?: string;
          sessionId?: string;
        }) {
          await (
            window as unknown as { recordM6Local: (r: unknown) => Promise<void> }
          ).recordM6Local(intent);
          if (intent.kind === "finishSetup") {
            needsSetup = false;
            return emit();
          }
          if (intent.kind === "mode" && intent.mode) {
            mode = intent.mode;
            return emit();
          }
          if (intent.kind === "openProject" && intent.projectId) {
            activeMachineId = intent.machineId ?? activeMachineId;
            activeProjectId = intent.projectId;
            activeSessionId = intent.sessionId;
            return emit();
          }
          if (intent.kind === "switch" && intent.machineId) {
            activeMachineId = intent.machineId;
            return emit();
          }
          return makeView();
        },
        async settings(req: { kind: string; action?: string }) {
          await (
            window as unknown as { recordM6Settings: (r: unknown) => Promise<void> }
          ).recordM6Settings(req);
          if (req.kind === "probe") return { tools: [] };
          if (req.kind === "update") {
            return {
              update:
                req.action === "local"
                  ? { ok: false, cancelled: true, message: "已取消更新。" }
                  : { ok: false, message: "无法检查更新，请检查网络连接后重试。".repeat(5) },
            };
          }
          if (req.kind === "service") {
            if (req.action === "inspect") {
              return {
                service: {
                  ok: true,
                  message: "应用托管已启用，登录时自动启动。",
                  link: linkState,
                  registration: "enabled",
                  login: true,
                },
              };
            }
            if (req.action === "installLink") {
              linkState = "installed";
              return {
                service: { ok: true, message: "已安装命令链接。", link: linkState },
              };
            }
            if (req.action === "disable") {
              return new Promise((resolve) => {
                drainResolver = resolve;
              });
            }
            if (req.action === "cancelDrain") {
              drainResolver?.({ service: { ok: false, message: "操作已取消。" } });
              drainResolver = null;
              return { service: { ok: false, message: "已请求取消等待，请稍后核对服务状态。" } };
            }
          }
          return { tools: [] };
        },
        async system(intent: { kind: string; browserId?: string }) {
          await (
            window as unknown as { recordM6System: (r: unknown) => Promise<void> }
          ).recordM6System(intent);
          if (intent.kind === "browsers") {
            return { browsers: ["com.apple.Safari", "com.google.Chrome"], browserId };
          }
          if (intent.kind === "browser") {
            if (intent.browserId === "com.apple.Safari") throw Error("save failed");
            browserId = intent.browserId ?? "";
            return { browsers: ["com.apple.Safari", "com.google.Chrome"], browserId };
          }
          if (intent.kind === "privacy") {
            disk = "granted";
            return {};
          }
          return {};
        },
        onSystem(fn: (e: unknown) => void) {
          sysListeners.add(fn);
          return () => sysListeners.delete(fn);
        },
      },
    });
  });

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${server.url}/app?desktop=koto`);

  // 1. First-run 5-step immersive onboarding opens automatically (Welcome -> Permissions -> Keychain -> Harnesses -> Ready)
  const onboarding = page.locator("[data-onboarding-modal='true']");
  await expect(onboarding).toBeVisible();
  await expect(onboarding).toContainText("欢迎使用 Koto");
  await onboarding.getByRole("button", { name: "开始配置" }).click();
  await expect(onboarding).toHaveAttribute("data-onboarding-step", "permissions");
  await expect(onboarding).toContainText("解锁 Koto 的");
  await onboarding.getByRole("button", { name: "下一步" }).click();
  await expect(onboarding).toHaveAttribute("data-onboarding-step", "harnesses");
  await expect(onboarding).toContainText("已为你探测");
  await onboarding.getByRole("button", { name: "下一步" }).click();
  await expect(onboarding).toHaveAttribute("data-onboarding-step", "ready");
  await expect(onboarding).toContainText("添加一个项目");
  await onboarding.getByRole("button", { name: "上一步" }).click();
  await expect(onboarding).toHaveAttribute("data-onboarding-step", "harnesses");
  await onboarding.getByRole("button", { name: "下一步" }).click();
  await onboarding.getByRole("button", { name: "开始使用 Koto" }).click();
  await expect(onboarding).toHaveCount(0);
  expect(localCalls.some((c) => (c as { kind?: string }).kind === "finishSetup")).toBe(true);

  // 2. Open Settings via native menu command -> verify General: browser, service drain/cancel, command link, privacy
  await page.evaluate(() => {
    (window as unknown as { __emitSystem?: (e: unknown) => void }).__emitSystem?.({
      kind: "command",
      command: "settings",
    });
  });
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();
  const notifications = page.getByRole("region", { name: "通知提示" });
  await dialog.locator("#settings-高级").click();
  await expect(dialog.getByRole("button", { name: "安装链接" })).toBeVisible();
  await expect(notifications.getByRole("status")).toHaveCount(0);
  await expect(dialog).not.toContainText("应用托管已启用，登录时自动启动。");
  const motion = await page.evaluateHandle(() => {
    const positions: number[] = [];
    const sample = () => {
      const toast = document.querySelector('[aria-label="通知提示"] [role="status"]');
      if (toast) positions.push(toast.getBoundingClientRect().top);
      else if (positions.length) return;
      requestAnimationFrame(sample);
    };
    sample();
    return positions;
  });
  await dialog.getByRole("button", { name: "检查状态", exact: true }).click();
  await expect(notifications.getByRole("status")).toHaveText("应用托管已启用，登录时自动启动。");
  await notifications.getByRole("button", { name: "关闭提示" }).click();
  await expect(notifications.getByRole("status")).toHaveCount(0);
  await expect(notifications).toHaveCount(0, { timeout: 800 });
  const positions = await motion.jsonValue();
  expect(positions[0]).toBeLessThan(52);
  expect(Math.max(...positions)).toBeCloseTo(52);
  expect(positions.at(-1)).toBeLessThan(52);
  await expect(dialog).not.toContainText("/Applications/KotoMac.app");
  await dialog.locator("#settings-关于").click();

  await dialog.getByRole("button", { name: "检查更新" }).click();
  const updateFailure = notifications.getByRole("alert");
  await expect(updateFailure).toHaveText("无法检查更新，请检查网络连接后重试。".repeat(5));
  await expect(dialog.getByRole("switch", { name: "自动检查更新" })).toBeVisible();
  await expect(dialog).not.toContainText("无法检查更新");
  await expect(updateFailure).toHaveCSS("font-size", "14px");
  await expect(updateFailure.locator("svg").first()).toHaveCSS("width", "20px");
  await expect.poll(async () => (await updateFailure.boundingBox())?.y).toBe(52);
  const bounds = await updateFailure.boundingBox();
  expect(bounds?.y).toBe(52);
  expect(bounds?.height).toBeGreaterThan(44);
  expect(bounds?.width).toBeLessThanOrEqual(480);
  if (!bounds) throw Error("Missing update failure");
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 50, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 180, y, { steps: 12 });
  await page.mouse.up();
  await expect(updateFailure).toHaveCount(0, { timeout: 1200 });
  await dialog.getByRole("button", { name: "更多更新操作" }).click();
  await page.getByRole("button", { name: "选择更新包…" }).click();
  await expect(dialog.getByRole("button", { name: "检查更新" })).toBeEnabled();
  await expect(page.getByText("已取消更新。")).toHaveCount(0);
  // Default browser switch
  await dialog.locator("#settings-常规").click();
  await dialog.getByRole("combobox", { name: "默认网页浏览器" }).click();
  await page.getByRole("option", { name: "com.google.Chrome" }).click();
  await expect
    .poll(() =>
      systemCalls.some(
        (c) =>
          (c as { kind?: string; browserId?: string }).kind === "browser" &&
          (c as { browserId?: string }).browserId === "com.google.Chrome",
      ),
    )
    .toBe(true);

  await expect(notifications.getByRole("status")).toHaveCount(0);
  const browser = dialog.getByRole("combobox", { name: "默认网页浏览器" });
  await browser.click();
  await page.getByRole("option", { name: "com.apple.Safari" }).click();
  await expect(notifications.getByRole("alert")).toHaveText("保存默认浏览器失败，请重试");
  await expect(browser).toContainText("com.google.Chrome");
  await notifications.getByRole("button", { name: "关闭提示" }).click();
  await expect(notifications.getByRole("alert")).toHaveCount(0);
  await dialog.locator("#settings-高级").click();
  // Command link install carries settingsGesture
  const installLinkBtn = dialog.getByRole("button", { name: "安装链接" });
  await expect(installLinkBtn).toHaveAttribute("data-settings-action", /"installLink"/);
  await installLinkBtn.click();
  await expect(dialog.getByRole("button", { name: "移除链接" })).toBeVisible();

  await expect(notifications.getByRole("status")).toHaveText("已安装命令链接。");
  await expect(dialog).not.toContainText("已安装命令链接。");
  // Drain wait -> cancelDrain
  await dialog.getByRole("button", { name: "关闭服务" }).click();
  await expect(dialog).toContainText("正在等待服务停止…");
  await dialog.getByRole("button", { name: "取消等待" }).click();
  await expect(dialog.getByRole("button", { name: "关闭服务" })).toBeVisible();

  // Privacy permissions refresh (styled status column tags)
  await dialog.getByRole("button", { name: "打开系统设置" }).first().click();
  await dialog.getByRole("button", { name: "重新检查" }).click();
  await expect(
    dialog.locator('[data-permission-pane="disk"] [data-permission-status="granted"]'),
  ).toHaveText("已授权");
  await expect(dialog.locator('[data-permission-pane="automation"]')).toHaveCount(0);

  // 3. Native panel guard blocks Esc while open
  await page.evaluate(() => {
    (window as unknown as { __emitSystem?: (e: unknown) => void }).__emitSystem?.({
      kind: "panel",
      open: true,
    });
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __emitSystem?: (e: unknown) => void }).__emitSystem?.({
      kind: "panel",
      open: false,
    });
  });

  // 4. Switch to 服务连接 & 快捷键 tabs
  await page.locator("#settings-服务连接").click();
  await expect(dialog.locator("[data-settings-service='true']")).toBeVisible();
  await expect(dialog).toContainText("已连接 Hub");
  await expect(dialog).toContainText("Mac Studio");

  await page.locator("#settings-快捷键").click();
  await expect(dialog.locator("[data-settings-shortcuts='true']")).toBeVisible();
  await expect(dialog).toContainText("打开变更审阅");
  await dialog.getByRole("combobox", { name: "发送快捷键" }).click();
  await page.getByRole("option", { name: "⌘/Ctrl+Enter 发送" }).click();

  // 5. Reopen onboarding from 高级
  await page.locator("#settings-高级").click();
  await dialog.getByRole("button", { name: "重新打开" }).click();
  await expect(onboarding).toBeVisible();
  await expect(onboarding).toContainText("欢迎使用 Koto");
  await onboarding.getByRole("button", { name: "关闭引导" }).click();
  await expect(onboarding).toHaveCount(0);

  // 6. Deep link switches session via system event
  await page.evaluate(() => {
    (window as unknown as { __emitSystem?: (e: unknown) => void }).__emitSystem?.({
      kind: "session",
      machineId: "m-local",
      projectId: "p-2",
      sessionId: "s-2",
    });
  });
  await expect
    .poll(() =>
      localCalls.some(
        (c) =>
          (c as { kind?: string; sessionId?: string }).kind === "openProject" &&
          (c as { sessionId?: string }).sessionId === "s-2",
      ),
    )
    .toBe(true);
});

test("M6：本机安全上限、远程上限隔离与项目授权（主目录策略、初始化脚本与权限保存）", async ({
  page,
}) => {
  const projectCalls: unknown[] = [];
  await page.exposeFunction("recordM6Project", (req: unknown) => {
    projectCalls.push(req);
  });

  await page.addInitScript(() => {
    let revision = 1;
    type AuthLevel = "context-only" | "read-only" | "approve-required" | "auto-dispatch";
    type RunMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    const localState: {
      machine: {
        machineId: string;
        epochId: string;
        localCeiling: AuthLevel;
        maxRuntimeMode: RunMode;
        mindMaxRuntimeMode: RunMode;
        allowRemoteTerminal: boolean;
        effectiveAuthorizationLevel: AuthLevel;
        effectiveMindMaxRuntimeMode: RunMode;
      };
      projects: {
        projectId: string;
        name: string;
        rootPath: string;
        updatedAt: string;
        worktreeSetupCommand: string;
        allowMainWorkspaceDispatch: boolean;
        authorizationLevel: AuthLevel;
        maxRuntimeMode: RunMode;
        mindMaxRuntimeMode: RunMode;
      }[];
    } = {
      machine: {
        machineId: "m-local",
        epochId: "ep-1",
        localCeiling: "approve-required",
        maxRuntimeMode: "auto",
        mindMaxRuntimeMode: "auto-accept-edits",
        allowRemoteTerminal: true,
        effectiveAuthorizationLevel: "read-only",
        effectiveMindMaxRuntimeMode: "approval-required",
      },
      projects: [
        {
          projectId: "p-1",
          name: "Koto",
          rootPath: "/workspace/koto",
          updatedAt: "2026-12-18T00:00:00.000Z",
          worktreeSetupCommand: "",
          allowMainWorkspaceDispatch: false,
          authorizationLevel: "read-only",
          maxRuntimeMode: "auto-accept-edits",
          mindMaxRuntimeMode: "approval-required",
        },
      ],
    };
    const remoteState: typeof localState = {
      machine: {
        machineId: "m-remote",
        epochId: "ep-r1",
        localCeiling: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        effectiveAuthorizationLevel: "read-only",
        effectiveMindMaxRuntimeMode: "approval-required",
      },
      projects: [
        {
          projectId: "p-r1",
          name: "RemoteRepo",
          rootPath: "/srv/remote",
          updatedAt: "2026-12-18T00:00:00.000Z",
          worktreeSetupCommand: "",
          allowMainWorkspaceDispatch: false,
          authorizationLevel: "read-only",
          maxRuntimeMode: "auto-accept-edits",
          mindMaxRuntimeMode: "approval-required",
        },
      ],
    };

    const view = {
      revision: ++revision,
      connected: true,
      targetKey: "tk-m6-auth",
      machineId: "m-local",
      projectId: "p-1",
      detail: "ready",
      assistantName: "小琴",
      maxRuntimeMode: "auto",
      machines: [
        { machineId: "m-local", name: "本机", local: true, connected: true },
        { machineId: "m-remote", name: "Mac Studio", local: false, connected: true },
      ],
      projects: [{ id: "p-1", name: "Koto", path: "/workspace/koto" }],
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          status: "ready",
          enabled: true,
          defaultModel: "gpt-5.3-codex",
          models: [{ id: "gpt-5.3-codex", name: "gpt-5.3-codex", levels: [] }],
        },
      ],
      rows: [],
      directory: {
        locations: [
          {
            machineId: "m-local",
            machine: "本机",
            online: true,
            projects: [{ id: "p-1", name: "Koto", path: "/workspace/koto" }],
          },
        ],
        items: [],
      },
    };

    Object.assign(window, {
      kotoDevRuntime: {
        getInfo: () => Promise.reject(new Error("simulate-daily-instance")),
      },
      koto: {
        listen() {
          return () => {};
        },
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 1 };
        },
        async local() {
          return view;
        },
        async settings() {
          return { tools: [] };
        },
        async projects(req: {
          kind: string;
          machineId?: string;
          worktreeSetupCommand?: string;
          allowMainWorkspaceDispatch?: boolean;
          localCeiling?: "context-only" | "read-only" | "approve-required" | "auto-dispatch";
          maxRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
          mindMaxRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
          allowRemoteTerminal?: boolean;
          authorizationLevel?: "context-only" | "read-only" | "approve-required" | "auto-dispatch";
        }) {
          await (
            window as unknown as { recordM6Project: (r: unknown) => Promise<void> }
          ).recordM6Project(req);
          const target = req.machineId === "m-remote" ? remoteState : localState;
          if (req.kind === "ceiling" && req.machineId === "m-local") {
            target.machine = {
              ...target.machine,
              ...(req.localCeiling ? { localCeiling: req.localCeiling } : {}),
              ...(req.maxRuntimeMode ? { maxRuntimeMode: req.maxRuntimeMode } : {}),
              ...(req.mindMaxRuntimeMode ? { mindMaxRuntimeMode: req.mindMaxRuntimeMode } : {}),
              ...(req.allowRemoteTerminal !== undefined
                ? { allowRemoteTerminal: req.allowRemoteTerminal }
                : {}),
            };
          }
          if (req.kind === "edit" && target.projects[0]) {
            target.projects[0] = {
              ...target.projects[0],
              worktreeSetupCommand: req.worktreeSetupCommand ?? "",
              allowMainWorkspaceDispatch: Boolean(req.allowMainWorkspaceDispatch),
              updatedAt: "2026-12-18T00:05:00.000Z",
            };
          }
          if (req.kind === "policy" && target.projects[0]) {
            target.projects[0] = {
              ...target.projects[0],
              ...(req.authorizationLevel ? { authorizationLevel: req.authorizationLevel } : {}),
              ...(req.maxRuntimeMode ? { maxRuntimeMode: req.maxRuntimeMode } : {}),
              ...(req.mindMaxRuntimeMode ? { mindMaxRuntimeMode: req.mindMaxRuntimeMode } : {}),
              updatedAt: "2026-12-18T00:06:00.000Z",
            };
          }
          return target;
        },
        async system() {
          return {};
        },
        onSystem() {
          return () => {};
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".desktop[data-connected]")).toBeVisible();
  await page.keyboard.press("Meta+,");
  const dialog = page.getByRole("dialog", { name: "设置" });
  await expect(dialog).toBeVisible();

  // 1. 执行权限: local machine shows 本机安全上限, remote machine hides it and caps grant options
  await page.locator("#settings-执行权限").click();
  await expect(dialog.locator("[data-setting-id='permissions-ceiling']")).toBeVisible();
  await dialog.getByRole("switch", { name: "允许远程终端" }).click();
  const saveCeiling = dialog.getByRole("button", { name: "保存上限" });
  await expect(saveCeiling).toHaveAttribute("data-projects-action", /"kind":"ceiling"/);
  await saveCeiling.click();
  await expect
    .poll(() =>
      projectCalls.some(
        (c) =>
          (c as { kind?: string; allowRemoteTerminal?: boolean }).kind === "ceiling" &&
          (c as { allowRemoteTerminal?: boolean }).allowRemoteTerminal === false,
      ),
    )
    .toBe(true);

  // Switch to remote device: 本机安全上限 must NOT be shown, and out-of-ceiling grant ("自动派发") is disabled inside Select!
  await dialog.getByRole("tab", { name: "Mac Studio" }).click();
  await expect(dialog.locator("[data-setting-id='permissions-ceiling']")).toHaveCount(0);
  await dialog
    .locator("[data-setting-id='permissions-grant']")
    .getByRole("combobox", { name: "小琴跨设备授权" })
    .click();
  await expect(page.getByRole("option", { name: "自动派发" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.keyboard.press("Escape");

  // 2. 项目: no "新建会话" button in Settings; edit Worktree setup command + allowMainWorkspaceDispatch + project policy via Select
  await page.locator("#settings-项目").click();
  await expect(
    dialog.locator("[data-project-row='p-1']").getByRole("button", { name: "新建会话" }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "管理项目 Koto" }).click();
  await dialog.getByLabel("Koto Worktree 初始化脚本").fill("pnpm install");
  await dialog.getByRole("switch", { name: "允许小琴在主目录派发任务" }).click();
  const saveProject = dialog.getByRole("button", { name: "保存项目" });
  await expect(saveProject).toHaveAttribute("data-projects-action", /"kind":"edit"/);
  await saveProject.click();
  await expect
    .poll(() =>
      projectCalls.some(
        (c) =>
          (c as { kind?: string; allowMainWorkspaceDispatch?: boolean }).kind === "edit" &&
          (c as { allowMainWorkspaceDispatch?: boolean }).allowMainWorkspaceDispatch === true,
      ),
    )
    .toBe(true);

  // Project policy via Select: 完全访问 disabled (capped at auto); update maxRuntimeMode -> auto
  await dialog
    .locator("[data-project-policy-picker='p-1']")
    .getByRole("combobox", { name: "项目权限上限" })
    .click();
  await expect(page.getByRole("option", { name: "完全访问" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByRole("option", { name: "自动执行" }).click();
  const savePolicy = dialog.getByRole("button", { name: "保存授权" });
  await expect(savePolicy).toHaveAttribute("data-projects-action", /"kind":"policy"/);
  await savePolicy.click();
  await expect
    .poll(() =>
      projectCalls.some(
        (c) =>
          (c as { kind?: string; maxRuntimeMode?: string }).kind === "policy" &&
          (c as { maxRuntimeMode?: string }).maxRuntimeMode === "auto",
      ),
    )
    .toBe(true);

  // 3. 服务连接: unpaired state shows pairing link input + disabled verify button when empty
  await page.locator("#settings-服务连接").click();
  const pairInput = dialog.getByRole("textbox", { name: "客户端配对链接" });
  await expect(pairInput).toBeVisible();
  await expect(dialog.getByRole("button", { name: "校验配对" })).toBeDisabled();
  await pairInput.fill("koto://enroll?hub=https%3A%2F%2Fhub.example&code=OTC-123456&role=client");
  await expect(dialog.getByRole("button", { name: "校验配对" })).toBeEnabled();
});

test("M7：助理主对话、推理步骤、引用与固定上下文、恢复重试、任务抽屉与全屏看板、深链与快捷键", async ({
  page,
}) => {
  const intents: unknown[] = [];
  const menuStates: unknown[] = [];

  await page.exposeFunction("recordM7Intent", (intent: unknown) => {
    intents.push(intent);
  });
  await page.exposeFunction("recordM7Menu", (state: unknown) => {
    menuStates.push(state);
  });

  await page.addInitScript(() => {
    let rejectFirstAttach = true;

    let revision = 1;
    let systemListener: ((event: unknown) => void) | undefined;
    const listeners = new Set<(view: unknown) => void>();

    const assistant = {
      binding: {
        bindingId: "b",
        status: "online",
        displayName: "小琴",
        sessionId: "mind-primary",
        capabilities: [
          "kanban",
          "context",
          "dispatch",
          "interrupt",
          "commands",
          "skills",
          "steer",
          "approvals",
        ],
      },
      connected: true,
      busy: false,
      checked: true,
      status: "idle",
      sessionId: "mind-primary",
      questions: [
        {
          kind: "elicitation",
          async: true,
          requestId: "async:mind:turn-1",
          sessionId: "mind-primary",
          turnId: "turn-1",
          title: "补充提问",
          choices: [],
          questions: [
            { id: "platform", question: "目标平台", options: [{ label: "手机端", value: "ios" }] },
          ],
        },
      ],
      questionHistory: {} as Record<string, string>,
      draft: {
        text: "",
        references: [{ uri: "koto://machine/m-remote/project/p-remote" }],
        attachments: [{ id: "att-1", filename: "trace.log", sizeBytes: 512 }],
      },
      pending: {
        clientActionId: "act-unknown-1",
        input: {
          text: "请核对远端构建结果",
          references: [{ uri: "koto://kanban/task-1" }],
          attachments: [{ id: "att-2", filename: "build.txt", sizeBytes: 256 }],
        },
      },
      failed: undefined,
      pinnedFocus: [{ uri: "koto://machine/m-local/project/p-local" }],
      groups: [
        {
          role: "user",
          messages: [
            {
              messageId: "m-u-1",
              sessionId: "mind-primary",
              role: "user",
              text: "请帮我追踪远端 API 回归问题",
              status: "complete",
              createdAt: "2026-12-19T01:00:00.000Z",
              references: ["koto://kanban/task-1", "koto://kanban/deleted-task"],
              attachments: [{ filename: "spec.md", mimeType: "text/markdown", sizeBytes: 1024 }],
            },
          ],
        },
        {
          role: "assistant",
          finalReplyId: "m-a-2",
          messages: [
            {
              messageId: "m-a-1",
              sessionId: "mind-primary",
              turnId: "turn-1",
              role: "tool",
              text: "检查 Mac Studio / API 最新提交",
              reasoning: "先核对远端设备在线状态和权限上限",
              status: "complete",
              createdAt: "2026-12-19T01:00:04.000Z",
              references: [],
              attachments: [],
            },
            {
              messageId: "m-a-2",
              sessionId: "mind-primary",
              turnId: "turn-1",
              role: "assistant",
              text: "已整理排查步骤并提交派发请求，请在上方确认。",
              status: "complete",
              createdAt: "2026-12-19T01:00:10.000Z",
              references: ["koto://kanban/task-1"],
              attachments: [],
            },
          ],
        },
      ],
      stream: undefined,
      unknown: undefined,
      tasks: {
        scope: "hub-m7",
        connected: true,
        busy: false,
        stale: false,
        tasks: [
          {
            taskId: "task-1",
            uri: "koto://kanban/task-1",
            title: "验证跨机派发同步",
            description: "核对双端审批只生效一次",
            status: "in_progress",
            priority: "high",
            labels: ["M7"],
            comments: [],
            updatedAt: "2026-12-19T01:00:00.000Z",
          },
          {
            taskId: "task-2",
            uri: "koto://kanban/task-2",
            title: "已完成归档任务",
            description: "",
            status: "done",
            priority: "normal",
            labels: [],
            comments: [],
            updatedAt: "2026-12-19T00:30:00.000Z",
          },
        ],
      },
      dispatch: {
        token: "disp-tok-1",
        connected: true,
        pending: [],
        notice: "",
        machines: [
          { machineId: "m-local", name: "本机", online: true, locked: false },
          { machineId: "m-remote", name: "Mac Studio", online: true, locked: false },
        ],
        globalLocked: false,
        links: [],
        proposals: [
          {
            proposalId: "prop-1",
            sourceMindSessionId: "mind-primary",
            status: "pending",
            action: "create_coding_session",
            targetMachineId: "m-remote",
            targetMachineName: "Mac Studio",
            targetProjectId: "p-remote",
            targetProjectName: "API",
            title: "排查远端测试",
            branch: "main",
            dirty: false,
            prompt: "运行 pnpm test 并汇报失败用例",
            requestedRuntimeMode: "approval-required",
            mindMaxRuntimeMode: "auto-accept-edits",
            workspace: "main",
            targetHarnessId: "codex",
            dispatchedSessionId: undefined as string | undefined,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      },
    };

    const view = {
      revision: ++revision,
      connected: true,
      targetKey: "tk-m7-1",
      mode: "embedded",
      hubStatus: "connected",
      machineId: "m-local",
      projectId: "p-local",
      sessionId: "s-local-1",
      detail: "ready",
      assistantName: "小琴",
      maxRuntimeMode: "full-access",
      machines: [
        { machineId: "m-local", name: "本机", local: true, connected: true },
        { machineId: "m-remote", name: "Mac Studio", local: false, connected: true },
      ],
      projects: [{ id: "p-local", name: "Koto", path: "/workspace/koto" }],
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          status: "ready",
          enabled: true,
          defaultModel: "gpt-5.3-codex",
          models: [{ id: "gpt-5.3-codex", name: "gpt-5.3-codex", levels: [] }],
        },
      ],
      rows: [],
      session: {
        title: "本机会话",
        cwd: "/workspace/koto",
      },
      directory: {
        locations: [
          {
            machineId: "m-local",
            machine: "本机",
            online: true,
            projects: [{ id: "p-local", name: "Koto", path: "/workspace/koto" }],
          },
          {
            machineId: "m-remote",
            machine: "Mac Studio",
            online: true,
            projects: [{ id: "p-remote", name: "API", path: "/srv/api" }],
          },
        ],
        items: [
          {
            machineId: "m-local",
            machine: "本机",
            online: true,
            projectId: "p-local",
            project: "Koto",
            projectPath: "/workspace/koto",
            path: "/workspace/koto",
            sessionId: "s-local-1",
            title: "本机会话",
            tool: "Codex",
            running: false,
            settled: false,
            attention: false,
            updatedAt: "2026-12-19T01:00:00.000Z",
          },
        ],
      },
      assistant,
    };

    const emit = () => {
      view.revision = ++revision;
      const snap = structuredClone(view);
      for (const listener of listeners) listener(snap);
      return snap;
    };

    Object.assign(window, {
      __startMindTurn: () => {
        Object.assign(assistant, {
          activeTurnId: "t",
          status: "running",
          skills: [{ name: "review", description: "审查更改" }],
        });
        assistant.groups.push({
          role: "assistant",
          messages: [
            Object.assign(
              {
                messageId: "approval",
                sessionId: "mind-primary",
                role: "assistant",
                text: "",
                status: "complete",
                createdAt: new Date().toISOString(),
                references: [],
                attachments: [],
              },
              {
                approval: {
                  messageId: "approval",
                  sessionId: "mind-primary",
                  bindingId: "b",
                  turnId: "t",
                  requestId: "r",
                  title: "检查目录",
                  target: "src",
                  impact: "只读",
                  command: `ls src/${"a".repeat(220)}`,
                  choices: ["deny", "once", "session"],
                  actionable: true,
                  status: "pending",
                },
              },
            ),
          ],
        });
        emit();
      },
      __emitM7System: (event: unknown) => systemListener?.(event),
      kotoDevRuntime: {
        getInfo: () => Promise.reject(new Error("simulate-daily-instance")),
      },
      koto: {
        listen(listener: (v: unknown) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 1 };
        },
        async local(intent: {
          kind: string;
          action?: { kind?: string; text?: string; uri?: string; title?: string; taskId?: string };
        }) {
          await (
            window as unknown as { recordM7Intent: (i: unknown) => Promise<void> }
          ).recordM7Intent(intent);
          if (intent.kind === "assistant" && intent.action) {
            if (intent.action.kind === "approve") {
              const last = assistant.groups.at(-1)?.messages[0];
              if (last && "approval" in last && last.approval && typeof last.approval === "object")
                Object.assign(last.approval, { status: "approved", decision: "once" });
            }
            if (intent.action.kind === "answerQuestion") {
              assistant.questions = [];
              assistant.questionHistory["m-a-2"] = "目标平台\n手机端";
            }
            if (intent.action.kind === "draft" && typeof intent.action.text === "string") {
              assistant.draft.text = intent.action.text;
            }
            if (intent.action.kind === "pasteAttachment") {
              await new Promise((resolve) => setTimeout(resolve, 150));
              assistant.draft.attachments.push({
                id: "photo",
                filename: "粘贴.png",
                sizeBytes: 128,
              });
            }
            if (intent.action.kind === "pin" && intent.action.uri) {
              assistant.pinnedFocus.push({ uri: intent.action.uri });
              assistant.draft.references = assistant.draft.references.filter(
                (r) => r.uri !== intent.action?.uri,
              );
            }
            if (intent.action.kind === "unpin" && intent.action.uri) {
              assistant.pinnedFocus = assistant.pinnedFocus.filter(
                (r) => r.uri !== intent.action?.uri,
              );
            }
            if (intent.action.kind === "retry" || intent.action.kind === "discard") {
              assistant.pending = undefined as unknown as typeof assistant.pending;
            }
            if (intent.action.kind === "addReference" && intent.action.uri) {
              if (!assistant.draft.references.some((r) => r.uri === intent.action?.uri)) {
                assistant.draft.references.push({ uri: intent.action.uri });
              }
            }
            if (intent.action.kind === "send") {
              assistant.groups.push({
                role: "user",
                messages: [
                  {
                    messageId: `m-u-${Date.now()}`,
                    sessionId: "mind-primary",
                    role: "user",
                    text: assistant.draft.text,
                    status: "complete",
                    createdAt: new Date().toISOString(),
                    references: assistant.draft.references.map((r) => r.uri),
                    attachments: [],
                  },
                ],
              });
              assistant.draft.text = "";
              assistant.draft.references = [];
              assistant.draft.attachments = [];
            }
          }
          if (intent.kind === "task" && intent.action?.kind === "attach" && intent.action.taskId) {
            if (rejectFirstAttach) {
              rejectFirstAttach = false;
              return { ...emit(), assistantError: "暂时无法转入任务，请重试。" };
            }
            const uri = `koto://kanban/${intent.action.taskId}`;
            if (!assistant.draft.references.some((r) => r.uri === uri)) {
              assistant.draft.references.push({ uri });
            }
          }
          return emit();
        },
        async settings() {
          return { tools: [] };
        },
        async projects() {
          return undefined;
        },
        async system(intent: { kind?: string }) {
          if (intent.kind === "menu") {
            await (
              window as unknown as { recordM7Menu: (s: unknown) => Promise<void> }
            ).recordM7Menu(intent);
          }
          return {};
        },
        onSystem(listener: (e: unknown) => void) {
          systemListener = listener;
          return () => {
            systemListener = undefined;
          };
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".desktop[data-connected]")).toBeVisible();

  // Sidebar Mind button is enabled, displays dynamic assistantName & pending dispatch count,
  // and sidebar footer displays connected machine count & opens "服务连接"
  const mindBtn = page.locator("[data-sidebar-mind='true']");
  await expect(mindBtn).toBeEnabled();
  await expect(mindBtn).toContainText("小琴");
  const eyes = mindBtn.locator(".robotEyes");
  const eyeX = () => eyes.evaluate((node) => node.getBoundingClientRect().x);
  const center = await eyes.boundingBox();
  if (!center) throw Error("Missing robot eyes");
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    await page.emulateMedia({ reducedMotion });
    const head = mindBtn.locator(".robotHead");
    await expect
      .poll(() => head.evaluate((node) => getComputedStyle(node).transform === "none"))
      .toBe(reducedMotion === "reduce");
    await page.mouse.move(1, center.y, { steps: 3 });
    await expect.poll(eyeX).toBeLessThan(center.x - 2);
    await page.mouse.move(1150, center.y, { steps: 3 });
    await expect.poll(eyeX).toBeGreaterThan(center.x + 2);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  // An explicit app preference wins even when macOS requests reduced motion.
  await page.keyboard.press("Meta+,");
  await page.locator("#settings-外观").click();
  const motionChoice = page.getByRole("combobox", { name: "减少动态效果" });
  for (const choice of ["从不减少", "始终减少", "跟随系统"]) {
    await motionChoice.click();
    await page.getByRole("option", { name: choice, exact: true }).click();
    const fullMotion = choice === "从不减少";
    await expect
      .poll(() => eyes.evaluate((node) => getComputedStyle(node).animationName))
      .toBe(fullMotion ? "kotoRobotBlink" : "none");
    await expect
      .poll(() =>
        mindBtn
          .locator(".robotHead")
          .evaluate((node) => getComputedStyle(node).transform !== "none"),
      )
      .toBe(fullMotion);
  }
  await page.keyboard.press("Escape");
  await expect(mindBtn).toContainText("1");
  await expect(page.locator("[data-sidebar-devices='true']")).toContainText("2 台设备在线");

  // Menu state includes assistant & kanban when paired
  await expect
    .poll(() =>
      menuStates.some((m) => {
        const enabled = (m as { enabled?: string[] }).enabled ?? [];
        return enabled.includes("assistant") && enabled.includes("kanban");
      }),
    )
    .toBe(true);

  // Switch to Assistant via sidebar click
  await mindBtn.click();
  await expect(page.locator("[data-transcript-kind='assistant']")).toBeVisible();
  const userMessage = page.locator(".assistantTranscript .userMessageWrap").first();
  await expect(userMessage).toBeVisible();
  await expect(userMessage.locator(".userMeta")).toHaveCount(0);
  await expect(page.locator("[data-transcript-kind='assistant']")).toContainText(
    "已整理排查步骤并提交派发请求",
  );

  const question = page.getByRole("region", { name: "补充提问" });
  await question.getByRole("button", { name: /手机端/ }).click();
  await expect(question).toHaveCount(0);
  expect(intents).toContainEqual(
    expect.objectContaining({
      kind: "assistant",
      action: {
        kind: "answerQuestion",
        answer: {
          requestId: "async:mind:turn-1",
          sessionId: "mind-primary",
          turnId: "turn-1",
          decision: "accept",
          answers: [{ id: "platform", selectedOptionId: "ios" }],
        },
      },
    }),
  );
  const history = page.locator("[data-transcript-kind='assistant'] details");
  await history.locator("summary").click();
  await expect(history.getByText(/目标平台/)).toBeVisible();

  // Assistant thinking/reasoning/processing steps must NEVER be displayed anywhere
  await expect(page.locator("[data-assistant-steps='true']")).toHaveCount(0);
  await expect(page.locator("[data-transcript-kind='assistant']")).not.toContainText("处理步骤");
  await expect(page.locator("[data-transcript-kind='assistant']")).not.toContainText(
    "先核对远端设备在线状态和权限上限",
  );

  // Clicking an invalid/deleted source inline tag reports localized stale error toast
  await page.getByRole("button", { name: "来源不可用" }).first().click();
  await expect(page.getByText("来源已失效或尚未同步，请刷新后重试。")).toBeVisible();

  // Pinned context bar displays existing pinned context (no reference capsule pills above composer)
  await expect(page.locator("[data-pinned-focus-bar='true']")).toContainText("本机 / Koto");
  await expect(page.locator("[data-assistant-composer-chips='true'] .m7SourceChip")).toHaveCount(0);

  // Recovery banner: 2-step confirm for unknown pending send with trusted gesture attrs
  const recovery = page.locator("[data-assistant-send-recovery='true']");
  await expect(recovery).toContainText("发送结果未知");
  await recovery.getByRole("button", { name: "核对发送结果" }).click();
  await recovery.getByRole("button", { name: "重新发送" }).click();
  const confirmRetry = recovery.getByRole("button", { name: "确认重发" });
  await expect(confirmRetry).toHaveAttribute("data-collaboration-target", "tk-m7-1");
  await expect(confirmRetry).toHaveAttribute("data-assistant-action", /"kind":"retry"/);
  await confirmRetry.click();
  await expect(recovery).toHaveCount(0);

  // Shared Lexical composer in Assistant mode: @ inserts inline rich-text MentionNode tag (no pill above composer)
  // and sent user message renders the exact same .inlineMentionTag style without raw koto:// syntax
  const assistantComposerBox = page.locator("[data-composer][data-assistant]");
  const editor = assistantComposerBox.locator("[data-lexical-editor]");
  await editor.click();
  await editor.pressSequentially("@验证");
  const mentionListbox = assistantComposerBox.getByRole("listbox", { name: "补全" });
  await expect(mentionListbox).toBeVisible();
  await expect(mentionListbox).toContainText("验证跨机派发同步");
  await expect(mentionListbox).toContainText("任务");
  await mentionListbox.getByRole("option").first().click();
  await expect(
    editor.locator("[data-chip='验证跨机派发同步'][data-mention-kind='task']"),
  ).toBeVisible();
  await expect(page.locator("[data-assistant-composer-chips='true'] .m7SourceChip")).toHaveCount(0);
  await editor.pressSequentially("继续同步远端日志");
  await expect
    .poll(() =>
      intents.some(
        (i) =>
          (i as { kind?: string; action?: { kind?: string; text?: string } }).kind ===
            "assistant" &&
          (i as { action?: { kind?: string; text?: string } }).action?.kind === "draft" &&
          (i as { action?: { text?: string } }).action?.text?.includes(
            "[验证跨机派发同步](koto://kanban/task-1)",
          ) &&
          (i as { action?: { text?: string } }).action?.text?.includes("继续同步远端日志"),
      ),
    )
    .toBe(true);
  await editor.evaluate((node) => {
    const data = new DataTransfer();
    data.items.add(new File(["png"], "粘贴.png", { type: "image/png" }));
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, cancelable: true, bubbles: true }),
    );
  });
  await page.keyboard.insertText("详情");
  await expect(editor.locator('[data-chip="粘贴.png"]')).toHaveCount(1);
  await expect(assistantComposerBox.getByText("粘贴.png", { exact: true })).toHaveCount(1);
  await page.locator("[data-assistant] [data-send-button]").click();
  await expect
    .poll(() => intents)
    .toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        action: expect.objectContaining({
          kind: "send",
          text: expect.stringContaining("继续同步远端日志[粘贴.png](#att-photo)详情"),
        }),
      }),
    );
  const sentUserMsg = page
    .locator("[data-transcript-kind='assistant'] [data-user-message='true']")
    .last();
  await expect(sentUserMsg).toContainText("继续同步远端日志");
  await expect(sentUserMsg).not.toContainText("koto://");
  await expect(sentUserMsg.locator(".inlineMentionTag[data-mention-kind='task']")).toHaveCount(1);
  await expect(sentUserMsg.locator(".inlineMentionTag[data-mention-kind='task']")).toContainText(
    "验证跨机派发同步",
  );
  await expect(assistantComposerBox).toHaveAttribute("data-compact", "true");

  await page.evaluate(() =>
    (window as unknown as { __startMindTurn: () => void }).__startMindTurn(),
  );
  const card = page.getByRole("region", { name: "操作请求" });
  await expect(card).toContainText("src · 只读");
  await expect(page.getByText("来源已失效或尚未同步，请刷新后重试。")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("approval.png") });
  await expect(card).not.toContainText("ls src");
  await page.setViewportSize({ width: 760, height: 720 });
  await card.getByRole("button", { name: "查看命令" }).click();
  await expect(card).toContainText("ls src");
  expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await card.getByRole("button", { name: "允许本次" }).click({ trial: true });
  const dispatchApproval = page.getByRole("button", { name: "允许派发" });
  await card.hover();
  await page.mouse.wheel(0, 3000);
  await dispatchApproval.click({ trial: true });
  await page.screenshot({ path: test.info().outputPath("approval-narrow.png") });
  await dispatchApproval.click();
  await expect
    .poll(() => intents.filter((intent) => (intent as { kind?: string }).kind === "dispatch"))
    .toEqual([
      expect.objectContaining({
        kind: "dispatch",
        action: expect.objectContaining({ kind: "approve", proposalId: "prop-1" }),
      }),
    ]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await card.getByRole("button", { name: "更多授权方式" }).click();
  await expect(page.getByText("始终允许", { exact: true })).toHaveCount(0);
  await page.getByText("本会话允许", { exact: true }).click();
  await expect(card).toContainText("无需再次确认");
  await card.getByRole("button", { name: "取消" }).click();
  await card.getByRole("button", { name: "允许本次" }).click();
  await expect(page.getByText("检查目录 · 已允许一次")).toBeVisible();
  await editor.click();
  await editor.fill("/missing");
  await expect(page.getByText("未找到命令或技能")).toBeVisible();
  await editor.fill("/");
  await expect(mentionListbox).toContainText("/status");
  await page.screenshot({ path: test.info().outputPath("commands.png") });
  await mentionListbox.getByText("/review", { exact: true }).click();
  await expect(assistantComposerBox.getByText("立即补充")).toHaveCount(0);
  await assistantComposerBox.getByRole("button", { name: "排队发送" }).click();
  await expect(sentUserMsg).toContainText("/review");
  await editor.click();
  await editor.pressSequentially("只看前端");
  await assistantComposerBox.getByText("立即补充").click();
  await expect
    .poll(() => intents)
    .toContainEqual(
      expect.objectContaining({
        kind: "assistant",
        action: expect.objectContaining({ kind: "send", targetTurnId: "t", text: "只看前端" }),
      }),
    );
  // Top floating identity capsule toggles Assistant Inspector Drawer (Grok Bot style), resizable sash present, Esc closes & returns focus
  await page.locator("[data-assistant-drawer-toggle='true']").click();
  const drawer = page.locator("[data-assistant-drawer='true']");
  await expect(drawer).toBeVisible();
  const drawerSash = page.getByRole("slider", { name: "助理面板宽度" });
  await expect(drawerSash).toBeVisible();
  await drawerSash.fill("420");
  await expect(drawerSash).toHaveValue("420");
  const avatar = drawer.locator("[data-assistant-avatar-trigger='true']");
  await avatar.click();
  const palette = page.getByRole("dialog", { name: "自定义头像" });
  await expect(palette.locator(".paSwatches button")).toHaveCount(8);
  await expect(palette.locator('input[type="file"]')).toHaveCount(0);
  const mint = palette.getByRole("button", { name: "薄荷绿" });
  await mint.click();
  await expect(mint).toHaveAttribute("aria-pressed", "true");
  await expect(
    palette.locator('.paStage > .paPortrait svg.assistantAvatar[data-color="green"]'),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(drawer).toBeVisible();
  const nameButton = drawer.locator(".m7DrawerNameBtn");
  const nameHeight = await nameButton.evaluate((node) => node.getBoundingClientRect().height);
  await nameButton.click();
  const nameField = drawer.getByRole("textbox", { name: "编辑显示名" });
  await expect(nameField).toBeFocused();
  await expect(nameField).toHaveCSS("height", nameHeight + "px");
  await nameField.press("Escape");
  await expect(nameButton).toBeVisible();
  await expect(drawer.locator("[data-assistant-drawer-settings='true']")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await page.locator("[data-assistant-drawer-toggle='true']").click();
  await expect(drawer).toBeVisible();
  await drawer.locator("[data-assistant-drawer-tab='kanban']").click();
  await drawer.getByRole("button", { name: /验证跨机派发同步/ }).click();
  await page.getByRole("button", { name: "转入小琴" }).click();
  await expect(
    page
      .getByRole("region", { name: "通知提示" })
      .getByRole("alert")
      .filter({ hasText: "暂时无法转入任务" }),
  ).toHaveText("暂时无法转入任务，请重试。");
  await expect(page.getByRole("dialog", { name: "任务详情" }).getByRole("alert")).toHaveCount(0, {
    timeout: 500,
  });
  await page.getByRole("button", { name: "转入小琴" }).click();
  await expect
    .poll(() =>
      intents.some(
        (i) =>
          (i as { kind?: string; action?: { kind?: string } }).kind === "task" &&
          (i as { action?: { kind?: string } }).action?.kind === "attach",
      ),
    )
    .toBe(true);

  // Full-page Kanban via deep-link koto://kanban/task-1 opens task editor focused on task-1
  await page.evaluate(() => {
    (window as unknown as { __emitM7System: (e: unknown) => void }).__emitM7System({
      kind: "kanban",
      taskId: "task-1",
    });
  });
  await expect(page.locator("[data-kanban-page='true']")).toBeVisible();
  const taskDialog = page.getByRole("dialog", { name: "任务详情" });
  await expect(taskDialog).toBeVisible();
  await taskDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "返回小琴" }).click();
  await expect(page.locator("[data-transcript-kind='assistant']")).toBeVisible();

  // ⌘K search in live mode includes Assistant and Kanban entries
  await page.keyboard.press("Meta+k");
  const searchDialog = page.getByRole("dialog", { name: "搜索会话" });
  await expect(searchDialog).toBeVisible();
  await expect(searchDialog.locator("[data-search-session-id='mind']")).toContainText("小琴");
  await expect(searchDialog.locator("[data-search-session-id='kanban']")).toContainText("任务看板");
  await searchDialog.locator("[data-search-session-id='kanban']").click();
  await expect(page.locator("[data-kanban-page='true']")).toBeVisible();
});

test("M7：派发审批、紧急停止、跨机交接、派发来源跳转、助理设置与纯远程零项目场景", async ({
  page,
}) => {
  const intents: unknown[] = [];
  const settingsCalls: unknown[] = [];

  await page.exposeFunction("recordM7bIntent", (intent: unknown) => {
    intents.push(intent);
  });
  await page.exposeFunction("recordM7bSettings", (req: unknown) => {
    settingsCalls.push(req);
  });

  await page.addInitScript(() => {
    let revision = 1;
    const listeners = new Set<(v: unknown) => void>();

    const assistant = {
      binding: {
        bindingId: "b",
        status: "online",
        displayName: "小琴",
        sessionId: "mind-primary",
        capabilities: ["kanban", "context", "dispatch", "interrupt"],
      },
      connected: true,
      busy: false,
      checked: false,
      status: "idle",
      sessionId: "mind-primary",
      draft: { text: "", references: [], attachments: [] },
      pending: undefined,
      failed: undefined,
      pinnedFocus: [],
      groups: [],
      stream: undefined,
      unknown: undefined,
      tasks: { scope: "hub-m7", connected: true, busy: false, stale: false, tasks: [] },
      dispatch: {
        token: "disp-tok-2",
        connected: true,
        pending: [],
        notice: "",
        machines: [
          { machineId: "m-local", name: "本机", online: true, locked: false },
          { machineId: "m-remote", name: "Mac Studio", online: true, locked: false },
        ],
        globalLocked: false,
        preview: undefined as unknown,
        prepared: undefined as unknown,
        options: undefined as unknown,
        links: [
          {
            parent: {
              machineId: "m-local",
              projectId: "p-local",
              sessionId: "s-origin",
              title: "本机原始排查",
            },
            child: {
              machineId: "m-remote",
              projectId: "p-remote",
              sessionId: "s-remote-1",
              title: "远端派发会话",
            },
          },
        ],
        proposals: [
          {
            proposalId: "prop-2",
            sourceMindSessionId: "mind-primary",
            status: "pending",
            action: "create_coding_session",
            targetMachineId: "m-remote",
            targetMachineName: "Mac Studio",
            targetProjectId: "p-remote",
            targetProjectName: "API",
            title: "修复构建脚本",
            branch: "main",
            dirty: false,
            prompt: "检查 CI 失败原因",
            requestedRuntimeMode: "approval-required",
            mindMaxRuntimeMode: "auto-accept-edits",
            workspace: "main",
            targetHarnessId: "codex",
            dispatchedSessionId: undefined as string | undefined,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          },
        ],
      },
    };

    const view = {
      revision: ++revision,
      connected: true,
      targetKey: "tk-m7-2",
      mode: "remote",
      remote: true,
      hubStatus: "connected",
      machineId: "m-remote",
      projectId: "p-remote",
      sessionId: "s-remote-1",
      detail: "ready",
      assistantName: "小琴",
      maxRuntimeMode: "auto",
      machines: [{ machineId: "m-remote", name: "Mac Studio", local: false, connected: true }],
      projects: [{ id: "p-remote", name: "API", path: "/srv/api" }],
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          status: "ready",
          enabled: true,
          defaultModel: "gpt-5.3-codex",
          models: [{ id: "gpt-5.3-codex", name: "gpt-5.3-codex", levels: [] }],
        },
      ],
      rows: [
        {
          id: "r-1",
          seq: 1,
          kind: "user",
          text: "开始排查",
          timestamp: Date.now(),
        },
      ],
      session: {
        title: "远端派发会话",
        cwd: "/srv/api",
        branch: "main",
      },
      directory: {
        locations: [
          {
            machineId: "m-remote",
            machine: "Mac Studio",
            online: true,
            projects: [{ id: "p-remote", name: "API", path: "/srv/api" }],
          },
        ],
        items: [
          {
            machineId: "m-remote",
            machine: "Mac Studio",
            online: true,
            projectId: "p-remote",
            project: "API",
            projectPath: "/srv/api",
            path: "/srv/api",
            sessionId: "s-remote-1",
            sourceMindSessionId: "mind-primary",
            title: "远端派发会话",
            tool: "Codex",
            running: false,
            settled: false,
            attention: false,
            updatedAt: "2026-12-19T01:00:00.000Z",
          },
        ],
      },
      assistant,
    };

    const emit = () => {
      view.revision = ++revision;
      const snap = structuredClone(view);
      for (const listener of listeners) listener(snap);
      return snap;
    };

    Object.assign(window, {
      kotoDevRuntime: {
        getInfo: () => Promise.reject(new Error("simulate-daily-instance")),
      },
      koto: {
        listen(listener: (v: unknown) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async readStatus() {
          return { service: "disabled", disk: "granted", browserCount: 1 };
        },
        async local(intent: {
          kind: string;
          action?: {
            kind?: string;
            proposalId?: string;
            lock?: boolean;
            prompt?: string;
            note?: string;
          };
        }) {
          await (
            window as unknown as { recordM7bIntent: (i: unknown) => Promise<void> }
          ).recordM7bIntent(intent);
          if (intent.kind === "dispatch" && intent.action) {
            if (intent.action.kind === "panic") {
              assistant.dispatch.globalLocked = Boolean(intent.action.lock);
            }
            if (intent.action.kind === "approve") {
              const p = assistant.dispatch.proposals.find(
                (item) => item.proposalId === intent.action?.proposalId,
              );
              if (p) {
                p.status = "approved";
                assistant.dispatch.notice = "已批准并派发。";
                p.dispatchedSessionId = "s-remote-1";
              }
            }
            if (intent.action.kind === "preview") {
              assistant.dispatch.preview = {
                previewId: "prev-1",
                machineId: "m-remote",
                sessionId: "s-remote-1",
                title: "远端派发会话",
                branch: "main",
                verified: true,
                hasUncommittedChanges: true,
                changedFilesCount: 2,
                hasUnpushedCommits: true,
                unpushedCommitCount: 1,
                targets: [
                  {
                    machineId: "m-local",
                    projectId: "p-local",
                    name: "Koto",
                    path: "/workspace/koto",
                  },
                ],
              };
            }
            if (intent.action.kind === "prepare") {
              assistant.dispatch.prepared = {
                confirmationId: "conf-1",
                renderedPrompt: "【交接简报】继续排查远端 CI 失败，已定位 2 处改动。",
                action: { previewId: "prev-1" },
              };
            }
          }
          return emit();
        },
        async settings(req: { kind: string; patch?: { displayName?: string } }) {
          await (
            window as unknown as { recordM7bSettings: (r: unknown) => Promise<void> }
          ).recordM7bSettings(req);
          if (req.kind === "assistant") {
            return {
              assistant: {
                status: "online",
                displayName: "小琴",
                adapter: "basic",
                bindingId: "b",
                capabilities: [],
              },
            };
          }
          if (req.kind === "updateAssistant") {
            view.assistantName = req.patch?.displayName ?? view.assistantName;
            assistant.binding.displayName = view.assistantName;
            emit();
            return {
              assistant: {
                status: "online",
                displayName: req.patch?.displayName ?? "小琴",
                adapter: "basic",
                bindingId: "b",
                capabilities: [],
              },
            };
          }
          return { tools: [] };
        },
        async projects() {
          return undefined;
        },
        async system() {
          return {};
        },
        onSystem() {
          return () => {};
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".desktop[data-connected]")).toBeVisible();

  // Remote-only footer label & dispatched session lineage banner
  await expect(page.locator("[data-sidebar-devices='true']")).toContainText("1 台设备在线");
  await expect(page.locator("[data-dispatched-origin='true']")).toContainText("小琴派发");
  await expect(page.locator("[data-handoff-lineage='true']")).toContainText("本机原始排查");

  // Topbar must NOT contain a "跨设备交接" button; cross-machine handoff opens from the sidebar session context menu
  await expect(page.locator("[data-cross-handoff-trigger='true']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "跨设备交接" })).toHaveCount(0);
  await page.locator(".sessionRow", { hasText: "远端派发会话" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "交接会话…" }).click();
  const handoffDialog = page.locator("[data-cross-handoff-modal='true']");
  await expect(handoffDialog).toBeVisible();
  await handoffDialog.getByRole("button", { name: "读取交接目标" }).click();
  await expect(handoffDialog).toContainText("有 2 个文件未提交");
  await expect(handoffDialog).toContainText("有 1 次提交未推送");
  await handoffDialog.getByRole("combobox", { name: "目标设备与项目" }).click();
  await page.getByRole("option", { name: /本机 · Koto/ }).click();
  await handoffDialog.getByRole("button", { name: "预览简报" }).click();
  await expect(handoffDialog).toContainText("【交接简报】继续排查远端 CI 失败");
  const confirmHandoff = handoffDialog.getByRole("button", { name: "确认交接" });
  await expect(confirmHandoff).toHaveAttribute("data-collaboration-target", "tk-m7-2");
  await expect(confirmHandoff).toHaveAttribute("data-dispatch-action", /"kind":"handoff"/);
  await confirmHandoff.click();
  await expect(handoffDialog).toHaveCount(0);

  // Jump from dispatched coding session back to Assistant via "前往小琴会话"
  await page.locator("[data-jump-assistant-origin='true']").click();
  await expect(page.locator("[data-dispatch-proposal='prop-2']")).toBeVisible();
  await expect(page.locator("[data-composer][data-assistant]")).toHaveAttribute(
    "data-compact",
    "true",
  );

  // Emergency global panic stop inside right-side Inspector Drawer locks approval, then unlock re-enables and approves dispatch
  await page.locator("[data-assistant-drawer-toggle='true']").click();
  const inspector = page.locator("[data-assistant-drawer='true']");
  await expect(inspector).toBeVisible();
  await inspector.locator("[data-emergency-trigger='true']").click();
  const confirmPanic = inspector.getByRole("button", { name: "确认全局停止" });
  await expect(confirmPanic).toHaveAttribute("data-collaboration-target", "tk-m7-2");
  await expect(confirmPanic).toHaveAttribute("data-dispatch-action", /"kind":"panic"/);
  await confirmPanic.click();
  await expect(page.locator("[data-dispatch-section='true']")).toContainText("已全局紧急停止");
  await expect(
    page
      .locator("[data-transcript-kind='assistant'] [data-dispatch-proposal='prop-2']")
      .getByRole("button", { name: "允许派发" }),
  ).toBeDisabled();

  // Unlock global panic stop inside drawer
  await inspector.locator("[data-emergency-trigger='true']").click();
  await inspector.getByRole("button", { name: "确认解除锁定" }).click();
  const approveBtn = page
    .locator("[data-transcript-kind='assistant'] [data-dispatch-proposal='prop-2']")
    .getByRole("button", { name: "允许派发" });
  await expect(approveBtn).toBeEnabled();
  const proposal = page.locator(
    "[data-transcript-kind='assistant'] [data-dispatch-proposal='prop-2']",
  );
  await proposal.getByRole("button", { name: "查看任务" }).click();
  await proposal.getByLabel("任务内容").fill("检查构建失败原因");
  await expect(approveBtn).toHaveAttribute("data-dispatch-action", /检查构建失败原因/);
  await expect(approveBtn).toHaveAttribute("data-collaboration-target", "tk-m7-2");
  await expect(approveBtn).toHaveAttribute("data-dispatch-action", /"kind":"approve"/);
  await approveBtn.click();
  await expect(page.locator("[data-dispatch-proposal='prop-2']")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "通知提示" }).getByRole("status")).toHaveText(
    "已批准并派发。",
  );
  await expect(page.locator("[data-transcript-kind='assistant']")).toContainText(
    "修复构建脚本 · 已允许派发",
  );
  await expect(page.locator(".chat .lane")).not.toContainText("近期派发");
  await expect(inspector.locator("[data-drawer-recent-dispatches='true']")).toContainText(
    "近期派发（1）",
  );

  // Sidebar footer device button jumps directly to Settings -> 服务连接; 助理 tab uses "助理" copy & saves settings with trusted gesture
  await page.locator("[data-sidebar-devices='true']").click();
  const settingsDialog = page.getByRole("dialog", { name: "设置" });
  await expect(settingsDialog.locator("[data-settings-service='true']")).toBeVisible();
  await expect(settingsDialog.getByRole("button", { name: "复制配对链接" })).toHaveAttribute(
    "data-variant",
    "accent",
  );
  await expect(settingsDialog.getByRole("button", { name: "切换设备" })).toHaveCount(0);
  await page.locator("#settings-助理").click();
  await expect(settingsDialog.locator("[data-settings-assistant='true']")).toBeVisible();
  await expect(settingsDialog.locator("[data-settings-assistant='true'] h3")).toHaveText("助理");
  await settingsDialog.getByRole("button", { name: "编辑名称" }).click();
  const nameInput = settingsDialog.getByRole("textbox", { name: "显示名" });
  await nameInput.fill("阿琴");
  await expect(nameInput).toHaveAttribute("data-settings-action", /updateAssistant/);
  await nameInput.press("Enter");
  await expect
    .poll(() =>
      settingsCalls.some(
        (c) =>
          (c as { kind?: string; patch?: { displayName?: string } }).kind === "updateAssistant",
      ),
    )
    .toBe(true);
  await expect(page.locator("[data-sidebar-mind='true']")).toContainText("阿琴");
});

test("手机多图正文先显示，缩略图逆序到达不移动阅读位置，原图按需读取", async ({ page }) => {
  const waiting = new Map<string, () => void>();
  const originals: string[] = [];
  await page.exposeFunction("loadImage", async (id: string, thumbnail: boolean) => {
    if (thumbnail) await new Promise<void>((resolve) => waiting.set(id, resolve));
    else originals.push(id);
    return {
      kind: "attachmentImage",
      uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    };
  });
  await page.addInitScript(
    (initial) => {
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async () => initial,
          files: ({ id, thumbnail }: { id: string; thumbnail: boolean }) =>
            (window as unknown as { loadImage: (id: string, thumb: boolean) => unknown }).loadImage(
              id,
              thumbnail,
            ),
        },
      });
    },
    {
      ...workspaceView,
      remote: false,
      rows: [
        {
          id: "u",
          kind: "user",
          text: "正文 [a.png](koto-attachment://file/a) 和 [b.png](koto-attachment://file/b)",
          attachments: ["a", "b"].map((id) => ({
            id,
            filename: `${id}.png`,
            imageRatio: 1,
            imageVersion: id,
          })),
        },
        { id: "r", kind: "assistant", text: "后续内容\n\n".repeat(80) },
      ],
    },
  );
  await page.goto(`${server.url}/app?desktop=koto`);
  const bubble = page.locator(".userBubble");
  await expect(bubble).toContainText("正文");
  await expect.poll(() => waiting.size).toBe(2);
  const tags = bubble.locator("button[data-mention-kind=file]");
  await expect(tags).toHaveText(["a.png", "b.png"]);
  await tags.first().scrollIntoViewIfNeeded();
  await expect(tags.first()).toBeInViewport();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const top = () => bubble.evaluate((el) => el.getBoundingClientRect().bottom);
  const before = await top();
  for (const [id, index] of [
    ["b", 1],
    ["a", 0],
  ] as const) {
    waiting.get(id)?.();
    await expect(tags.nth(index).locator(":scope > img")).toHaveJSProperty("naturalWidth", 1);
    if (id === "b") await expect(tags.first().locator(":scope > img")).toHaveCount(0);
    expect(await top()).toBeCloseTo(before, 1);
  }
  expect(originals).toEqual([]);
  await tags.last().click();
  await expect(page.getByRole("dialog").getByAltText("b.png")).toBeVisible();
  await expect.poll(() => originals).toEqual(["b"]);
  const viewer = page.getByRole("dialog");
  await expect(viewer).toContainText("2 / 2");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByAltText("a.png")).toBeVisible();
  await viewer.getByRole("button", { name: "放大" }).click();
  await viewer.getByRole("button", { name: "下一张" }).click();
  await expect(viewer.getByAltText("b.png")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});

test("跨设备切换先选中设备与项目并允许输入，分支展示加载、重试与非 Git 收起态", async ({
  page,
}) => {
  const calls: Intent[] = [];
  await page.exposeFunction("recordRemoteSwitchIntent", (intent: Intent) => calls.push(intent));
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
            projects: [{ id: "p", name: "Koto", path: "/test/koto" }],
          },
          {
            machineId: "remote",
            machine: "virtues.local",
            online: true,
            needsConnection: true,
            projects: [],
          },
        ],
      },
      projects: [{ id: "p", name: "Koto", path: "/test/koto" }],
      projectId: "p",
      composerTarget: { projectId: "p" },
      workspaceOptions: {
        git: true,
        projectId: "p",
        path: "/test/koto",
        currentBranch: "main",
        localBranches: ["main"],
        branches: ["main"],
        worktrees: [],
      },
      workspaceOptionsStatus: "ready",
      rows: [],
      detail: "idle",
      pending: false,
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [{ id: "m", name: "测试模型" }],
        },
      ],
    };
    let branchAttempt = 0;
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        async readStatus() {
          return { service: "enabled", disk: "granted", browserCount: 0 };
        },
        listen(fn: typeof listener) {
          listener = fn;
          return () => {};
        },
        async local(intent: Intent) {
          await (
            window as Window &
              typeof globalThis & { recordRemoteSwitchIntent: (i: Intent) => Promise<void> }
          ).recordRemoteSwitchIntent(intent);
          if (intent.kind === "startMachineSession" || intent.kind === "startSession") {
            view = {
              ...view,
              revision: view.revision + 1,
              machineId: "remote",
              remote: true,
              connected: true,
              targetKey: "remote",
              directory: {
                items: [],
                locations: [
                  {
                    machineId: "local",
                    machine: "本机",
                    online: true,
                    projects: [{ id: "p", name: "Koto", path: "/test/koto" }],
                  },
                  {
                    machineId: "remote",
                    machine: "virtues.local",
                    online: true,
                    projects: [{ id: "rp", name: "Koto", path: "/home/virtues/Koto" }],
                  },
                ],
              },
              projects: [{ id: "rp", name: "Koto", path: "/home/virtues/Koto" }],
              projectId: "rp",
              composerTarget: { projectId: "rp" },
              harnesses: [],
              catalogStatus: "loading",
              workspaceOptions: undefined,
              workspaceOptionsStatus: "loading",
            };
            setTimeout(() => {
              view = {
                ...view,
                revision: view.revision + 1,
                harnesses: [
                  { id: "codex", name: "Codex", models: [{ id: "m", name: "测试模型" }] },
                ],
                catalogStatus: "ready",
                workspaceOptionsStatus: "error",
              };
              listener(view);
            }, 80);
          }
          if (intent.kind === "workspaceOptions") {
            branchAttempt += 1;
            if (branchAttempt === 1) {
              view = {
                ...view,
                revision: view.revision + 1,
                workspaceOptions: {
                  git: false,
                  projectId: "rp",
                  path: "/home/virtues/Koto",
                  branches: [],
                  worktrees: [],
                },
                workspaceOptionsStatus: "ready",
              };
            }
          }
          return view;
        },
      },
    });
  });

  await page.goto(`${server.url}/app?desktop=koto`);
  await page.getByLabel("选择设备").click();
  await page.getByRole("menuitem", { name: "virtues.local" }).click();

  await expect(page.getByLabel("选择设备")).toContainText("virtues.local");
  await expect(page.getByLabel("选择项目")).toHaveAttribute("title", "/home/virtues/Koto");
  await expect(page.locator("[data-branch-loading='true']")).toContainText("加载分支中…");
  await expect(page.locator(".warning")).toHaveCount(0);

  const input = page.getByRole("textbox", { name: "消息" });
  await input.fill("连接期间先打字");
  await expect(input).toHaveText("连接期间先打字");
  await expect(page.locator("[data-send-button]")).toBeDisabled();

  await expect(page.locator("[data-branch-error='true']")).toContainText("分支加载失败 · 重试");
  await expect(page.locator("[data-send-button]")).toBeEnabled();

  await page.locator("[data-branch-error='true']").click();
  await expect(page.locator("[data-branch-error='true']")).toHaveCount(0);
  await expect(page.locator("[data-branch-loading='true']")).toHaveCount(0);
  await expect(page.locator("[data-branch-picker='true']")).toHaveCount(0);
  expect(calls.some((c) => c.kind === "workspaceOptions")).toBe(true);
});

test("连续粘贴时立即替换选区，后台完成后保留其间的输入和光标", async ({ page }) => {
  const calls = await openAttachmentComposer(page, "delayed");
  const input = page.getByRole("textbox", { name: "消息" });
  await input.click();
  await page.keyboard.insertText("左替尾");
  await input.press("ArrowLeft");
  await input.press("Shift+ArrowLeft");
  for (const value of ["甲", "乙"]) {
    await input.evaluate((node) => {
      const data = new DataTransfer();
      data.items.add(new File(["png"], "shot.png", { type: "image/png" }));
      node.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, cancelable: true, bubbles: true }),
      );
    });
    await page.keyboard.insertText(value);
  }
  await expect(input.locator('[data-chip="shot.png"]')).toHaveCount(2, { timeout: 3000 });
  await page.keyboard.insertText("丙");
  await expect
    .poll(() => calls.filter((i) => i.kind === "draft").at(-1))
    .toMatchObject({ prompt: "左[shot.png](#att-img0)甲[shot.png](#att-img1)乙丙尾" });
});

test("历史消息先于工具目录恢复时，技能标签随目录补齐", async ({ page }) => {
  await page.addInitScript(() => {
    let ready = false;
    const view: View = {
      revision: 1,
      pending: false,
      targetKey: "local",
      connected: true,
      projectId: "p",
      projects: [{ id: "p", name: "工作区", path: "/test" }],
      sessionId: "s",
      session: { title: "对话", cwd: "/test" },
      detail: "ready",
      strategy: {
        harnessId: "codex",
        model: "m",
        levels: [],
        runtimeMode: "full-access",
        settled: false,
      },
      harnesses: [],
      rows: [
        { kind: "user", text: "一系列问题 $to-spec", id: "u" },
        { kind: "user", text: "$implement-spec 开始实现吧", id: "v" },
      ],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        local: async () => view,
        listen(fn: (v: View) => void) {
          const load = () => {
            ready = true;
            fn({
              ...view,
              revision: 2,
              harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m", name: "当前" }] }],
            });
          };
          window.addEventListener("catalogReady", load);
          return () => window.removeEventListener("catalogReady", load);
        },
        complete: async () =>
          ready
            ? ["to-spec", "implement-spec"].map((label) => ({
                kind: "skill",
                label,
                token: "$" + label,
              }))
            : [],
      },
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.locator(".userBubble").last()).toContainText("开始实现吧");
  await page.evaluate(() => window.dispatchEvent(new Event("catalogReady")));
  await expect(page.locator(".userBubble [data-mention-kind=skill]")).toHaveText(
    ["To Spec", "Implement Spec"],
    { timeout: 2500 },
  );
});

async function setUpTerminalSwitch(page: Page) {
  await page.addInitScript((base) => {
    const scope = "e".repeat(64);
    const id = "one";
    const size = { cols: 80, rows: 24 };
    const items = [{ id, ...size, status: "live" as const, history: true as const }];
    const right = { mode: "split" as const, size: 480 };
    const layout = {
      ...base.workbench?.layout,
      right,
      pinned: ["terminal:one"],
      selected: "terminal:one",
    };
    const directory = ["session", "other"].map((sessionId) => ({
      sessionId,
      title: sessionId,
      machineId: "one",
      projectId: "repo",
      machine: "工作室",
      project: "Koto",
      path: "/workspace/koto",
      tool: "Codex",
      settled: false,
      online: true,
      updatedAt: "2026-12-17T12:00:00Z",
    }));
    let revision = 0;
    let publish: (view: ReturnType<typeof snapshot>) => void;
    let output: (frame: TerminalFrame) => void | Promise<void>;
    const calls: string[] = [];
    const mounted = new MutationObserver(() => {
      if (!document.querySelector("[data-terminal-host]")) return;
      mounted.disconnect();
      requestAnimationFrame(() => calls.push("firstPaint"));
    });
    mounted.observe(document, { childList: true, subtree: true });
    const frame = (text: string, replay = false) =>
      output({
        targetKey: "desktop",
        sessionId: "session",
        scope,
        id,
        data: new TextEncoder().encode(text),
        ...(replay ? { replay: size } : {}),
      });
    const snapshot = (sessionId: string, loading = false) => {
      const active = sessionId === "session" && !loading;
      return {
        ...base,
        sessionId,
        revision: ++revision,
        session: { ...base.session, title: sessionId },
        directory: { items: directory, locations: [] },
        detail: loading ? "loading" : "ready",
        workbench: active ? { scope, layout } : undefined,
        layoutPreview: loading
          ? { scope, right, terminalId: id, sessionInfoOpen: false }
          : undefined,
        terminals: active ? { dock: "right", collapsed: false, activeId: id, items } : undefined,
        backgroundTerminals: active ? [] : [{ sessionId: "session", scope, items }],
      };
    };
    let current = snapshot("session");
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      terminalCalls: calls,
      addOutput: (text = "\r\nbackground") => frame(text),
      koto: {
        listen(fn: typeof publish) {
          publish = fn;
          return () => {};
        },
        onTerminal(fn: typeof output) {
          output = fn;
          return () => {};
        },
        async terminal(request: { kind: string }) {
          calls.push(request.kind);
          if (request.kind === "restore") {
            await frame("restored", true);
            const host = document.querySelector("[data-terminal-host]");
            calls.push(host?.getAnimations().length ? "fade" : "direct");
          }
        },
        async local(intent: Intent) {
          if (intent.kind !== "openProject" || !intent.sessionId) return current;
          if (intent.sessionId === "session") {
            current = snapshot("session", true);
            publish(current);
            await new Promise<void>((resolve) => Object.assign(window, { finishOpen: resolve }));
          }
          current = snapshot(intent.sessionId);
          return current;
        },
      },
    });
  }, workspaceView);
  await page.goto(server.url + "/app?desktop=koto");
  await expect(page.locator("[data-terminal-host=one] .xterm-rows")).toContainText("restored");
}

async function expectTerminalFits(host: Locator) {
  await expect
    .poll(() =>
      host.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const row = el.querySelector(".xterm-rows > div:last-child");
        const cursor = row?.querySelector(".xterm-cursor")?.getBoundingClientRect();
        const grid = el.querySelector(".xterm-screen")?.getBoundingClientRect();
        if (!row || !grid || !cursor) return;
        const bottom = box.bottom - Number.parseFloat(style.paddingBottom);
        return {
          last: row.textContent?.includes("last gy_中文"),
          cursor: cursor.bottom <= bottom,
          bottom:
            grid.bottom <= bottom && bottom - grid.bottom < row.getBoundingClientRect().height,
          right: grid.right <= box.right - Number.parseFloat(style.paddingRight),
        };
      }),
    )
    .toEqual({ last: true, cursor: true, bottom: true, right: true });
}

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`终端 ${deviceScaleFactor}x`, () => {
    test.use({ deviceScaleFactor });
    test("终端满屏输出后末行、光标和最右列都在可见区域内", async ({ page }) => {
      await setUpTerminalSwitch(page);
      const host = page.locator("[data-terminal-host=one]");
      await page.evaluate(() =>
        Reflect.get(window, "addOutput")("output\r\n".repeat(100) + "last gy_中文"),
      );
      for (const height of [800, 723, 794, 636]) {
        await page.setViewportSize({ width: 1280, height });
        await expectTerminalFits(host);
      }
      const sash = page.locator("aside .wbSashInput");
      await sash.hover();
      await page.mouse.down();
      const handle = await sash.boundingBox();
      if (!handle) throw Error("missing workbench divider");
      await page.mouse.move(handle.x + 80, handle.y + 100, { steps: 5 });
      await page.mouse.up();
      await expect.poll(() => host.evaluate((el) => el.clientWidth)).toBeLessThan(400);
      await expectTerminalFits(host);
      await page.locator('[data-session-id="other"] .session').click();
      await page.locator('[data-session-id="session"] .session').click();
      await expect(page.locator("[data-terminal-preview]")).toBeVisible();
      await page.evaluate(() => Reflect.get(window, "finishOpen")());
      await expect(page.locator("[data-terminal-viewport]")).toBeVisible();
      await expectTerminalFits(host);
    });
  });
}

test("首次恢复终端在首帧请求历史，减少动态效果时直接显示，快切离开不接回旧终端", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setUpTerminalSwitch(page);
  const calls = await page.evaluate(() => Reflect.get(window, "terminalCalls") as string[]);
  expect(calls).toContain("direct");
  expect(calls.indexOf("restore")).toBeLessThan(calls.indexOf("firstPaint"));
  const other = page.locator('[data-session-id="other"] .session');
  await other.click();
  await page.locator('[data-session-id="session"] .session').click();
  await expect(page.locator("[data-terminal-preview]")).toHaveCount(1);
  await other.click();
  await page.evaluate(async () => {
    Reflect.get(window, "finishOpen")();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(other).toHaveAttribute("aria-current", "true");
  await expect(page.locator("aside [data-terminal-host]")).toHaveCount(0);
  await expect(page.locator("[data-terminal-park] [data-terminal-host]")).toHaveCount(1);
});

test("切回终端首帧复用后台画面，工作台就绪前保持只读且不重复回放", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await setUpTerminalSwitch(page);
  const host = page.locator("[data-terminal-host=one]");
  const original = await host.elementHandle();
  const other = page.locator('[data-session-id="other"] .session');
  const back = page.locator('[data-session-id="session"] .session');
  await other.click();
  await expect(page.locator("[data-terminal-park] [data-terminal-host]")).toHaveCount(1);
  await page.evaluate(() => Reflect.get(window, "addOutput")());
  await page.evaluate(() => {
    const frames: (number | null)[] = [];
    const sample = () => {
      if (!Reflect.has(window, "terminalFrames")) return;
      const panel = document.querySelector('.desktop > aside[aria-hidden="false"]');
      if (panel) {
        const rows = panel.querySelector(".xterm-rows");
        frames.push(
          rows?.textContent?.includes("restored") ? rows.getBoundingClientRect().top : null,
        );
      }
      requestAnimationFrame(sample);
    };
    Object.assign(window, { terminalFrames: frames });
    sample();
  });
  await back.click();
  await expect(page.locator("[data-terminal-preview][inert] .xterm-rows")).toContainText(
    "background",
  );
  expect(await host.getAttribute("data-terminal-input")).toBeNull();
  await page.evaluate(() => Reflect.get(window, "finishOpen")());
  await expect(page.locator("[data-terminal-viewport] .xterm-rows")).toContainText("background");
  await expect(host).toHaveAttribute("data-terminal-input", /input/);
  expect(await host.evaluate((el, old) => el === old, original)).toBe(true);
  const result = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const frames = Reflect.get(window, "terminalFrames") as (number | null)[];
    Reflect.deleteProperty(window, "terminalFrames");
    return { frames, calls: Reflect.get(window, "terminalCalls") as string[] };
  });
  expect(result.frames.length).toBeGreaterThan(1);
  expect(result.frames).not.toContain(null);
  expect(new Set(result.frames).size).toBe(1);
  expect(result.calls).toContain("fade");
  expect(result.calls.filter((kind) => kind === "restore" || kind === "input")).toEqual([
    "restore",
  ]);
});

test("切回多屏长图复用预览并保持位置，工作台不经过中间宽度", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const requests: unknown[] = [];
  await page.exposeFunction("readImage", (request: unknown) => {
    requests.push(request);
    return {
      kind: "attachmentImage",
      uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    };
  });
  await page.addInitScript((base) => {
    const items = ["session", "other"].map((sessionId) => ({
      machineId: "one",
      projectId: "repo",
      sessionId,
      title: sessionId,
      machine: "工作室",
      project: "Koto",
      path: "/workspace/koto",
      tool: "Codex",
      settled: false,
      online: true,
      updatedAt: "2026-12-17T12:00:00Z",
    }));
    let revision = 1;
    let id = "session";
    const snapshot = () => {
      const image = id === "session";
      return {
        ...base,
        revision: ++revision,
        sessionId: id,
        directory: { items, locations: [] },
        session: { ...base.session, title: id },
        workbench: image ? base.workbench : undefined,
        layoutPreview: image
          ? undefined
          : {
              scope: "b".repeat(64),
              right: { size: 360, mode: "split" },
              sessionInfoOpen: true,
            },
        detail: image ? "ready" : "loading",
        rows: image
          ? [
              base.rows[0],
              {
                id: "reply",
                kind: "assistant",
                text: "![长图](result.png)",
                attachments: [
                  {
                    id: "pic",
                    filename: "result.png",
                    offsets: [0],
                    imageVersion: "v1",
                    imageWidth: 2000,
                    imageRatio: 0.2,
                  },
                ],
              },
            ]
          : [{ kind: "user", id: "other", text: "其他会话" }],
      };
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen: () => () => {},
        system: async () => ({}),
        onSystem: () => () => {},
        files: Reflect.get(window, "readImage"),
        local: async (intent: Intent) => {
          if (intent.kind === "openProject" && intent.sessionId) id = intent.sessionId;
          return snapshot();
        },
      },
    });
  }, workspaceView);
  await page.goto(server.url + "/app?desktop=koto");
  const image = page.locator(".sizedReplyImage");
  await expect(image.locator("img")).toHaveJSProperty("naturalWidth", 1);
  await expect(image).toHaveCSS("height", "2100px");
  const scroll = page.locator(".transcriptViewport > .scroll");
  await scroll.evaluate((el) => {
    el.scrollTop = 720;
  });
  await page.locator('[data-session-id="other"] .session').click();
  await expect(page.locator(".sessionInfoPanel")).toBeVisible();
  const panel = page.locator(".desktop > aside");
  await expect(panel).toHaveAttribute("aria-hidden", "false");
  expect(await panel.evaluate((el) => el.getAnimations().length)).toBe(0);
  await page.locator('[data-session-id="session"] .session').click();
  await expect(image.locator("img")).toHaveJSProperty("naturalWidth", 1);
  await expect(page.locator(".sessionInfoPanel")).toHaveCount(0);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(720);
  expect(requests).toMatchObject([{ id: "pic", thumbnail: false, previewMaxPixel: 2100 }]);
});

test("远程回复的本地路径图片通过附件加载、放大和保存", async ({ page }) => {
  const text =
    "查看结果\n\n![效果图](/tmp/result.png)\n\n![原图](other.png)\n\n`![示例](code.png)`";
  const calls: { kind: string; id?: string }[] = [];
  await page.exposeFunction(
    "loadReplyFile",
    (request: { kind: string; id: string; thumbnail?: boolean }) => {
      calls.push(request);
      if (request.id === "other" && request.thumbnail)
        return { kind: "error", message: "图片暂不可用" };
      return request.kind === "saveAttachment"
        ? { kind: "saved" }
        : {
            kind: "attachmentImage",
            uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          };
    },
  );
  await page.addInitScript(
    (initial) =>
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async () => initial,
          files: Reflect.get(window, "loadReplyFile"),
        },
      }),
    {
      ...workspaceView,
      rows: [
        workspaceView.rows[0],
        {
          kind: "assistant",
          id: "reply",
          text,
          attachments: [
            {
              id: "other",
              filename: "other.png",
              imageVersion: "v1",
              imageRatio: 1,
              offsets: [text.indexOf("![原图]")],
            },
            {
              id: "shot",
              filename: "result.png",
              imageVersion: "v1",
              imageWidth: 1000,
              imageRatio: 1000 / 2400,
              offsets: [text.indexOf("![效果图]")],
            },
          ],
        },
      ],
    },
  );
  await page.goto(server.url + "/app?desktop=koto");
  const image = page.getByRole("button", { name: "放大图片：效果图" });
  await expect(image).toHaveCSS("width", "420px");
  await expect(image).toHaveCSS("height", "1008px");
  await image.scrollIntoViewIfNeeded();
  await expect(image.locator("img")).toHaveJSProperty("naturalWidth", 1);
  await expect(image).toHaveCSS("height", "1008px");
  await page.getByRole("button", { name: "放大图片：原图" }).scrollIntoViewIfNeeded();
  await expect(
    page.getByRole("button", { name: "放大图片：原图" }).locator("img"),
  ).toHaveJSProperty("naturalWidth", 1);
  await image.click();
  await page.getByRole("button", { name: "保存图片" }).click();
  await expect
    .poll(() => calls.filter((c) => c.id === "shot"))
    .toMatchObject([
      { kind: "attachmentImage", thumbnail: false, sessionId: "session" },
      { kind: "attachmentImage", thumbnail: false, sessionId: "session" },
      { kind: "saveAttachment", sessionId: "session" },
    ]);
});

test("回合结束后逐题选择，收起保留进度，自由回答不覆盖消息草稿", async ({ page }) => {
  const calls = await openRunningTools(page);
  const message = page.getByRole("textbox", { name: "消息", exact: true });
  await message.fill("原草稿");
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          turnActive: false,
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "async:ask",
              kind: "elicitation",
              async: true,
              title: "补充提问",
              choices: [],
              questions: [
                { id: "one", question: "系统", options: [{ label: "苹果", value: "mac" }] },
                {
                  id: "two",
                  question: "工具",
                  multiSelect: true,
                  options: [
                    { label: "甲", value: "a" },
                    { label: "乙", value: "b" },
                  ],
                },
              ],
            },
          ],
        },
      }),
    ),
  );
  const card = page.getByRole("region", { name: "补充提问" });
  await expect(card.getByText("跳过")).toHaveCount(0);
  await card.getByRole("button", { name: "填写回答" }).click();
  await expect(card.getByRole("textbox", { name: "回答" })).toBeFocused();
  await expect(message).toBeHidden();
  await card.getByRole("button", { name: /苹果/ }).click();
  await expect(card).toContainText("2 / 2");
  await expect(card.getByRole("button", { name: "提交回答" })).toBeDisabled();
  await card.getByRole("button", { name: "上一题" }).click();
  await expect(card.getByRole("button", { name: /苹果/ })).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: "下一题" }).click();
  const field = card.getByRole("textbox", { name: "回答" });
  await field.click();
  await page.keyboard.type("12");
  await page.keyboard.press("Alt+1");
  await expect(field).toHaveText("12");
  await card.getByRole("button", { name: "收起提问" }).click();
  await expect(message).toContainText("原草稿");
  await card.getByRole("button", { name: "展开提问" }).click();
  await expect(field).toHaveText("12");
  await card.getByRole("button", { name: /乙/ }).click();
  await card.getByRole("button", { name: "提交回答" }).click();
  await expect
    .poll(() => calls.filter((c) => c.kind === "answer"))
    .toMatchObject([
      {
        requestId: "async:ask",
        answers: [
          { id: "one", selectedOptionId: "mac" },
          { id: "two", selectedOptionIds: ["a", "b"], text: "12" },
        ],
      },
    ]);
});

test("提问按会话隔离草稿，允许跳过，并能展开另一端的回答", async ({ page }) => {
  const calls = await openRunningTools(page);
  const select = (sessionId: string) =>
    page.evaluate((sessionId) => {
      window.dispatchEvent(
        new CustomEvent("m2-update", {
          detail: {
            sessionId,
            requests: [
              {
                sessionId,
                turnId: "t1",
                requestId: "shared-id",
                kind: "elicitation",
                dismissible: true,
                choices: [],
                title: "问题",
                questions: [{ id: "why", question: "选择原因" }],
              },
              {
                sessionId,
                turnId: "t1",
                requestId: "next",
                kind: "elicitation",
                choices: [],
                title: "下组问题",
                questions: [{ id: "next", question: "下一步" }],
              },
            ],
          },
        }),
      );
    }, sessionId);
  await expect(page.getByRole("textbox", { name: "消息" })).toBeVisible();
  await select("s1");
  const card = page.getByRole("region", { name: "补充提问" });
  const field = card.getByRole("textbox", { name: "回答" });
  await expect(card).toContainText("还有 1 项");
  await field.fill("会话一的草稿");
  await select("s2");
  await expect(field).toHaveText("");
  await field.fill("会话二的草稿");
  await select("s1");
  await expect(field).toHaveText("会话一的草稿");
  await card.getByRole("button", { name: "跳过" }).click();
  await expect
    .poll(() => calls.filter((c) => c.kind === "answer"))
    .toMatchObject([{ sessionId: "s1", requestId: "shared-id", decision: "decline" }]);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          requests: [],
          turnActive: false,
          rows: [
            { id: "u1", kind: "user", text: "开始" },
            {
              id: "r",
              kind: "step",
              eventKind: "request_resolved",
              text: "补充提问已回答",
              requestResolution: {
                requestId: "next",
                kind: "elicitation",
                status: "resolved",
                decision: "accept",
                title: "下一步",
                detail: "下一步\n运行检查",
              },
            },
          ],
        },
      }),
    ),
  );
  await expect(card).toHaveCount(0);
  await page.getByRole("button", { name: /已回答.*下一步/ }).click();
  await expect(page.getByText(/运行检查/)).toBeVisible();
});

test("异步提问到达时继续输入的文字和回车仍属于消息", async ({ page }) => {
  const calls = await openRunningTools(page);
  const message = page.getByRole("textbox", { name: "消息", exact: true });
  await message.click();
  await page.keyboard.type("abcdef");
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          turnActive: false,
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "ask",
              kind: "elicitation",
              async: true,
              title: "发布目标",
              choices: [],
              questions: [{ id: "one", question: "你想先发布哪个版本？" }],
            },
          ],
        },
      }),
    );
  });
  await expect(page.getByRole("region", { name: "补充提问" })).toBeVisible();
  await page.keyboard.type("ghi");
  await expect(message).toBeFocused();
  await expect(page.getByRole("button", { name: "填写回答" })).toBeVisible();
  await expect(message).toHaveText("abcdefghi");
  await page.keyboard.press("Enter");
  await expect.poll(() => calls.at(-1)).toMatchObject({ kind: "prompt", prompt: "abcdefghi" });
  expect(calls.some((c) => c.kind === "answer")).toBe(false);
});

test("小窗口长提问从题首显示，滚动选项时仍可输入和提交", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 640 });
  const calls = await openRunningTools(page);
  const message = page.getByRole("textbox", { name: "消息", exact: true });
  await expect(message).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          turnActive: false,
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "long",
              kind: "elicitation",
              async: true,
              title: "发布目标",
              choices: [],
              questions: [
                {
                  id: "one",
                  question: "你想先发布哪个版本？".repeat(16),
                  options: Array.from({ length: 10 }, (_, i) => ({
                    label: "选项" + i,
                    description: "很长的描述".repeat(18),
                  })),
                },
              ],
            },
          ],
        },
      }),
    );
  });
  const card = page.getByRole("region", { name: "补充提问" });
  const submit = card.getByRole("button", { name: "提交回答" });
  const answer = card.getByRole("textbox", { name: "回答" });
  await expect(card.getByText(/^你想先/)).toBeInViewport({ ratio: 1 });
  await expect(message).toBeHidden();
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(answer).toBeInViewport({ ratio: 1 });
  await card.getByRole("button", { name: /选项9/ }).scrollIntoViewIfNeeded();
  await expect(answer).toBeInViewport({ ratio: 1 });
  await answer.fill("其他版本");
  await submit.click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ kind: "answer", answers: [{ id: "one", text: "其他版本" }] });
});

test("所有问题选填时可以直接提交空回答", async ({ page }) => {
  const calls = await openRunningTools(page);
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("m2-update", {
        detail: {
          turnActive: false,
          requests: [
            {
              sessionId: "s1",
              turnId: "t1",
              requestId: "optional",
              kind: "elicitation",
              async: true,
              title: "补充提问",
              choices: [],
              questions: [{ id: "note", question: "备注", required: false }],
            },
          ],
        },
      }),
    ),
  );
  const submit = page.getByRole("button", { name: "提交回答" });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect
    .poll(() => calls.filter((c) => c.kind === "answer"))
    .toMatchObject([{ decision: "accept", answers: [] }]);
});

test("软件更新从设置红点打开，稍后仍提醒，跳过后手动可见，后台下载后可安装", async ({ page }) => {
  await page.addInitScript((view) => {
    const latest = {
      version: "1.2.0",
      notes: "## 工作台\n- 可以从上次的位置继续下载",
      size: 371315109,
      date: "2026-12-26",
      history: [{ version: "1.1.0", notes: "改进工作台", date: "2026-12-23" }],
    };
    const state = {
      installed: "1.0.0",
      automatic: true,
      latest,
      skipped: "",
      stage: "idle",
      bytes: 10000000,
      rate: 1000000,
    };
    let failed = false;
    let notify: (value: unknown) => void = () => {};
    const send = () => notify(structuredClone(state));
    Object.assign(window, {
      kotoDevMock: {},
      finishDownload: () => {
        Object.assign(state, { stage: "verify" });
        send();
        Object.assign(state, { ready: latest, stage: "idle", partial: null });
        send();
      },
      koto: {
        listen: () => () => {},
        local: async () => view,
        readStatus: async () => ({}),
        onUpdates: (cb: typeof notify) => {
          notify = cb;
          send();
          return () => {};
        },
        settings: async ({ kind, action }: { kind: string; action: string }) => {
          if (kind !== "update") return { tools: [] };
          if (action === "check" && !failed) {
            failed = true;
            Object.assign(state, { detail: "官网 · 服务器响应异常（HTTP 439）" });
            send();
            return { update: { ok: false, message: "无法检查更新，请稍后重试。" } };
          }
          if (action === "skip") state.skipped = latest.version;
          if (action === "background" || action === "install")
            document.body.dataset.updateAction = action;
          if (action === "download")
            Object.assign(state, { stage: "download", partial: latest, skipped: "" });
          send();
          return { update: { ok: true, message: "" } };
        },
      },
    });
  }, workspaceView);
  await page.goto(server.url + "/app?desktop=mock");
  const gear = page.locator(".updateGear");
  await expect(gear.locator(".updateDot")).toBeVisible();
  await gear.click();
  await page.locator("#settings-常规").click();
  await expect(page.locator("#settings-常规 .updateDot")).toHaveCount(0);
  await expect(page.locator('[data-setting-id="general-updates"]')).toHaveCount(0);
  const search = page.getByLabel("搜索设置");
  await search.fill("检查更新");
  await search.press("Enter");
  await expect(page.locator("#settings-关于")).toHaveAttribute("aria-current", "true");
  await expect(
    page.locator('[data-settings-about] [data-setting-id="general-updates"]'),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看更新", exact: true }).click();
  const popup = page.locator(".softwareUpdate");
  await expect(popup).toContainText("可以从上次的位置继续下载");
  await expect(popup.locator("details:not([open])")).toContainText("1.1.0");
  await page.screenshot({ path: test.info().outputPath("software-update.png") });
  await popup.getByText("稍后再说").click();
  await expect(page.locator("#settings-关于 .updateDot")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("about-update.png") });
  await page.getByRole("button", { name: "查看更新", exact: true }).click();
  await popup.getByText("跳过此版本").click();
  await expect(gear.locator(".updateDot")).toHaveCount(0);
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  await expect(popup).not.toBeVisible();
  await page.getByRole("button", { name: "查看详情", exact: true }).click();
  await popup.getByText("查看详细信息").click();
  await expect(popup).toContainText("HTTP 439");
  await popup.getByText("重新检查").click();
  await popup.getByText("立即更新").click();
  await popup.getByText("后台下载").click();
  await expect(page.locator("body")).toHaveAttribute("data-update-action", "background");
  await page.keyboard.press("Escape");
  await expect(page.locator(".updateRing")).toBeVisible();
  await page.evaluate(() => (window as unknown as { finishDownload: () => void }).finishDownload());
  await page.getByRole("button", { name: "重启更新" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-update-action", "install");
  await expect(popup).not.toBeVisible();
});
