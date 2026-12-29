import { expect, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { Intent, View } from "../src/access.ts";
import { view } from "./workspace.fixture.ts";

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());

async function openComposer(page: Page, options: Partial<View> = {}) {
  const intents: Intent[] = [];

  await page.exposeFunction("recordIntent", (i: Intent) => intents.push(i));
  await page.addInitScript(
    (initial: View) => {
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          listen: (update: (next: View) => void) => {
            window.addEventListener("turn-finished", () => {
              initial.turnActive = false;
              update({ ...initial, revision: ++initial.revision });
            });
            return () => {};
          },
          local: async (i: Intent) => {
            await (window as unknown as { recordIntent(i: Intent): Promise<void> }).recordIntent(i);
            if (i.kind === "strategy" && initial.strategy && i.model) {
              initial.strategy.model = i.model;
              initial.strategy.fastMode = i.fastMode ?? false;
            }
            return {
              ...initial,
              revision: ++initial.revision,
              ...(i.kind === "strategy" && i.fastMode ? { error: "设备拒绝了快速模式" } : {}),
            };
          },
          subscriptionUsage: async ({
            targetKey,
            sessionId,
          }: {
            targetKey: string;
            sessionId: string;
          }) => ({
            status: "ok",
            windows: [
              {
                id: "one",
                group: targetKey + " " + sessionId,
                usedPercent: 35,
                windowDurationMins: 300,
              },
            ],
          }),
          complete: async () => [{ kind: "skill", label: "review", token: "$review" }],
        },
      });
    },
    {
      ...view,
      strategy: {
        harnessId: "codex",
        model: "m",
        runtimeMode: "full-access",
        levels: [],
        settled: false,
      },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m", name: "当前" }] }],
      tokenUsage: {
        contextTokens: 234,
        modelContextWindow: 1000,
        totalTokens: 500,
        inputTokens: 234,
        outputTokens: 266,
      },
      ...options,
    } satisfies View,
  );
  await page.goto(`${server.url}/app?desktop=koto`);
  const input = page.getByRole("textbox", { name: "消息" });
  return { input, intents, menu: page.getByRole("listbox") };
}

test("斜杠命令排在技能前，中文筛选后查看上下文并回到草稿原位", async ({ page }) => {
  const { input, intents, menu } = await openComposer(page);
  await input.fill("前 后");
  await input.press("ArrowLeft");
  await page.keyboard.insertText("/");
  await expect(menu).toContainText(/\/context.*review/i);
  await expect(menu.getByText(/^(命令|技能)$/)).toHaveCount(0);
  await page.keyboard.insertText("上下文");
  await menu.getByRole("option", { name: /\/context/ }).click();
  await expect(page.getByText("上下文占用")).toBeVisible();
  await expect(page.getByText(/234.*23%/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await page.keyboard.insertText("续");
  await expect(input).toHaveText("前 续后");
  expect(intents.some((i) => i.kind === "prompt")).toBe(false);
});

for (const running of [true, false]) {
  test(`压缩不发送消息，${running ? "生成中说明原因" : "空闲时请求当前会话"}`, async ({ page }) => {
    const { input, menu, intents } = await openComposer(page, {
      turnActive: running,
      strategy: {
        harnessId: "codex",
        model: "m",
        runtimeMode: "full-access",
        levels: [],
        settled: false,
        capabilities: { compactContext: true },
      },
    });
    await input.fill("草稿 /comp");
    const option = menu.getByRole("option", { name: /\/compact/ });
    await expect(option).toBeVisible();
    if (running) {
      await expect(option).toBeDisabled();
      await expect(option).toContainText("请等待当前任务结束");
    }
    await input.press("Enter");
    if (running) {
      await expect(input).toHaveText("草稿 /comp");
      expect(intents.some((i) => i.kind === "compact")).toBe(false);
    } else {
      await expect(input).toHaveText("草稿 ");
      await expect
        .poll(() => intents.filter((i) => i.kind === "compact"))
        .toEqual([expect.objectContaining({ sessionId: "session", projectId: "repo" })]);
    }
    expect(intents.some((i) => i.kind === "prompt" || i.kind === "stop")).toBe(false);
  });
}

test("订阅用量使用当前设备和会话，组词回车只确认输入", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page);
  await input.fill("草稿 /usage");
  await expect(menu.getByRole("option", { name: /\/usage/ })).toBeVisible();
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toHaveText("草稿 /usage");
  await input.press("Enter");
  const panel = page.getByRole("dialog", { name: "会话信息" });
  await expect(page.getByRole("button", { name: "会话信息" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("region", { name: "订阅用量" })).toHaveCount(1);
  const usage = panel.getByRole("region", { name: "订阅用量" });
  await expect(usage).toContainText("desktop session");
  await expect(usage).toContainText("已用 35%");
  await input.press("Escape");
  await expect(usage).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveText("草稿 ");
  expect(intents.some((i) => i.kind === "prompt")).toBe(false);
});

const levels = [
  { value: "low", label: "low" },
  { value: "high", label: "high" },
];
const models: Partial<View> = {
  strategy: {
    harnessId: "codex",
    model: "m",
    thinkingLevel: "low",
    runtimeMode: "full-access",
    levels,
    settled: false,
  },
  harnesses: [
    {
      id: "codex",
      name: "Codex",
      models: [
        { id: "alt", name: "备用" },
        { id: "m", name: "当前", supportsFastMode: true, levels },
      ],
    },
    { id: "claude", name: "Claude", models: [{ id: "sonnet", name: "Sonnet" }] },
  ],
};
test("快速模式只反转当前设置，设备拒绝后保留草稿并恢复原值", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page, models);
  await input.fill("草稿 /fa");
  await expect(menu.getByRole("option", { name: /\/fast/ })).toContainText("关闭");
  await input.press("Enter");
  await expect
    .poll(() => intents.filter((i) => i.kind === "strategy"))
    .toEqual([expect.objectContaining({ fastMode: true })]);
  await expect(page.getByText("设备拒绝了快速模式").first()).toBeVisible();
  const change = intents.find((i) => i.kind === "strategy");
  expect(change).not.toHaveProperty("model");
  expect(change).not.toHaveProperty("thinkingLevel");
  await expect(input).toHaveText("草稿 ");
  await page.keyboard.insertText("/fast");
  await expect(menu.getByRole("option", { name: /\/fast/ })).toContainText("关闭");
});

test("模型面板定位当前模型，搜索与逐级返回不改草稿，确认思考深度后继续输入", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page, models);
  await input.fill("前 后");
  await input.press("ArrowLeft");
  await page.keyboard.insertText("/mod");
  await input.press("Enter");
  const selected = menu.getByRole("option", { selected: true });
  await expect(page.getByText("ESC 返回", { exact: true })).toBeVisible();
  await expect(selected).toContainText("当前");
  await expect(menu).not.toContainText("Sonnet");
  await page.keyboard.type("alt");
  await expect(selected).toContainText("备用");
  await expect(input).toHaveText("前 /mod后");
  for (const key of ["Backspace", "Backspace", "Backspace", "ArrowUp", "ArrowUp", "ArrowRight"])
    await page.keyboard.press(key);
  await expect(selected).toContainText("低");
  await page.keyboard.press("Escape");
  await expect(selected).toContainText("思考深度");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(selected).toContainText("关闭");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowLeft");
  await expect(selected).toContainText("/model");
  expect(intents.some((i) => i.kind === "strategy")).toBe(false);
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("思考");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(input).toBeFocused();
  await page.keyboard.insertText("续");
  await expect(input).toHaveText("前 续后");
  await expect
    .poll(() => intents.filter((i) => i.kind === "strategy"))
    .toEqual([expect.objectContaining({ thinkingLevel: "high" })]);
  expect(intents.some((i) => i.kind === "prompt")).toBe(false);
});

test("新建会话跨智能体选模型，快速模式随模型能力消失，保留草稿", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page, {
    ...models,
    sessionId: undefined,
    session: undefined,
    strategy: undefined,
    workbench: undefined,
    rows: [],
    detail: "idle",
    composerTarget: { projectId: "repo" },
    composer: {
      projectId: "repo",
      prompt: "",
      attachments: [],
      model: "m",
      harnessId: "codex",
      fastMode: true,
    },
  });
  await input.fill("草稿 /");
  await expect(menu.getByRole("option", { name: /\/fast/ })).toContainText("开启");
  await page.keyboard.insertText("model");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("son");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("选择模型与思考深度")).toContainText("Sonnet");
  await expect(input).toHaveText("草稿 ");
  await page.keyboard.insertText("/");
  await expect(menu.getByRole("option", { name: /\/model/ })).toBeVisible();
  await expect(menu.getByRole("option", { name: /\/fast/ })).toHaveCount(0);
  await page.keyboard.insertText("model");
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("option", { selected: true })).toContainText("Sonnet");
  await expect(menu).not.toContainText("快速模式");
  expect(
    intents.some((i) => i.kind === "send" || i.kind === "prompt" || i.kind === "strategy"),
  ).toBe(false);
});

test("生成中切换到不支持快速模式的模型，只修改下一轮配置", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page, {
    ...models,
    turnActive: true,
    strategy: { ...models.strategy!, fastMode: true },
  });
  await input.fill("草稿 /model");
  await input.press("Enter");
  await page.keyboard.insertText("备用");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("选择模型与思考深度")).toContainText("下轮生效");
  await page.keyboard.insertText("/");
  await expect(menu).toContainText("/model");
  await expect(menu).not.toContainText("/fast");
  expect(intents.some((i) => i.kind === "prompt" || i.kind === "stop")).toBe(false);
  await expect
    .poll(() => intents.find((i) => i.kind === "strategy"))
    .toMatchObject({ sessionId: "session", model: "alt", fastMode: false });
  await page.evaluate(() => window.dispatchEvent(new Event("turn-finished")));
  await expect(page.getByLabel("选择模型与思考深度")).not.toContainText("下轮生效");
  expect(intents.filter((i) => i.kind === "strategy")).toHaveLength(1);
});

test("设备不支持压缩时，完整命令不作为消息发送", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page);
  await input.fill("草稿 /compact");
  await expect(page.getByText(/未找到/)).toBeVisible();
  await expect(menu).toHaveCount(0);
  await input.press("Enter");
  await expect(input).toHaveText("草稿 /compact");
  expect(intents.some((i) => i.kind === "prompt" || i.kind === "compact")).toBe(false);
});

test("Tab 离开命令或模型面板时保留原草稿，只补全技能", async ({ page }) => {
  const { input, menu, intents } = await openComposer(page, models);
  await input.fill("草稿 /fast");
  await expect(menu).toContainText("/fast");
  await input.press("Tab");
  await expect(input).toHaveText("草稿 /fast");
  await input.fill("草稿 /model");
  await input.press("Enter");
  await expect(menu).toContainText("当前");
  await page.keyboard.press("Tab");
  await expect(input).toHaveText("草稿 /model");
  expect(intents.some((i) => i.kind === "strategy")).toBe(false);
  await input.fill("草稿 $rev");
  await expect(menu).toContainText("Review");
  await input.press("Tab");
  await expect(input).toContainText("Review");
});

test("长模型列表只有可继续滚动的边缘渐隐，搜索缩短列表后恢复", async ({ page }) => {
  const { input, menu } = await openComposer(page, {
    harnesses: [
      {
        id: "codex",
        name: "Codex",
        models: Array.from({ length: 35 }, (_, i) => ({
          id: i ? "m" + i : "m",
          name: "模型 " + i,
        })),
      },
    ],
  });
  await input.fill("/model");
  await input.press("Enter");
  const search = page.getByRole("combobox", { name: /搜索模型/ });
  const fades = () =>
    menu.evaluate((node) =>
      ["::before", "::after"].map((p) => Number(getComputedStyle(node, p).opacity)),
    );
  await expect.poll(fades).toEqual([0, 1]);
  await menu.evaluate((node) => {
    node.scrollTop = 150;
  });
  await expect.poll(fades).toEqual([1, 1]);
  await menu.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect.poll(fades).toEqual([1, 0]);
  await search.fill("模型 34");
  await expect.poll(fades).toEqual([0, 0]);
  await page.getByRole("button", { name: "ESC 返回" }).click();
  await expect(input).toBeFocused();
  await expect(menu.getByRole("option", { name: /\/model/ })).toBeVisible();
});
