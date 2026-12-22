import { expect, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { View } from "../src/access.ts";
import type { SystemIntent } from "../src/system-types.ts";

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());

test("顶栏可拖选复制，正文引用与文字基线对齐，网页交给系统，文件路径可复制", async ({ page }) => {
  const actions: SystemIntent[] = [];
  const copies: string[] = [];
  await page.exposeFunction("recordWeb", (intent: SystemIntent) => actions.push(intent));
  await page.exposeFunction("recordCopy", (text: string) => copies.push(text));
  await page.addInitScript(() => {
    const record = window as Window &
      typeof globalThis & {
        recordWeb: (intent: SystemIntent) => Promise<void>;
        recordCopy: (text: string) => Promise<void>;
      };
    const view: View = {
      revision: 1,
      targetKey: "active",
      connected: true,
      projectId: "p",
      projects: [{ id: "p", name: "workspace", path: "/example" }],
      sessionId: "s",
      session: { title: "你好", cwd: "/example" },
      strategy: {
        harnessId: "codex",
        model: "m",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
      },
      rows: [
        { id: "1", kind: "user", text: "你好" },
        {
          id: "2",
          kind: "assistant",
          text: "参考 [《我的叔叔于勒》读后感](https://example.org/story) 和 [文章](/tmp/文章.md) 和 `src/chart.ts:18`。见 [定位](src/chart.ts:18)。",
        },
      ],
      detail: "ready",
      pending: false,
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m", name: "测试模型" }] }],
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        copy: record.recordCopy,
        listen: () => () => {},
        local: async () => view,
        system: async (intent: SystemIntent) => {
          if (intent.kind !== "menu") await record.recordWeb(intent);
          return {};
        },
      },
    });
    document.addEventListener("copy", (e) => {
      e.preventDefault();
      void record.recordCopy(window.getSelection()?.toString() ?? "");
    });
  });
  await page.goto(`${server.url}/app?desktop=koto`);
  const title = page.locator(".identity strong");
  await expect(title).toHaveText("你好");
  await expect(title).toHaveCSS("user-select", "text");
  await expect(page.locator(".identity .projectName")).toHaveCSS("user-select", "text");
  const box = await title.boundingBox();
  if (!box) throw Error("标题不可见");
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => copies[0]).toBe("你好");
  const link = page.getByRole("button", { name: "《我的叔叔于勒》读后感" });
  await expect(link).toHaveCSS("cursor", "pointer");
  await expect(link).toHaveCSS("opacity", "1");
  const metrics = await link.evaluate((el) => {
    const p = el.closest("p");
    if (!p?.firstChild || !el.firstChild) throw Error("缺少正文");
    const textBounds = (node: Node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const color = document.createElement("span");
    color.style.color = "var(--koto-accent-text)";
    p.append(color);
    const result = {
      delta: textBounds(el.firstChild).y - textBounds(p.firstChild).y,
      accent: getComputedStyle(color).color,
      actual: getComputedStyle(el).color,
    };
    color.remove();
    return result;
  });
  expect(Math.abs(metrics.delta)).toBeLessThan(1);
  expect(metrics.actual).toBe(metrics.accent);
  await link.click();
  await expect
    .poll(() => actions)
    .toEqual([{ kind: "web", url: "https://example.org/story", targetKey: "active" }]);
  await page.getByRole("button", { name: "文章", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已复制路径");
  expect(copies.at(-1)).toBe("/tmp/文章.md");
  await expect(page.locator("p code")).toHaveText("src/chart.ts:18");
  const file = page.getByRole("button", { name: "定位" });
  await expect(file).toHaveCSS("cursor", "pointer");
  await file.click();
  await expect.poll(() => copies.at(-1)).toBe("src/chart.ts:18");
  await page.evaluate(() => Object.assign(window.koto, { system: undefined }));
  await link.click();
  await expect(page.getByRole("status").filter({ hasText: "已复制链接" })).toBeVisible();
  expect(copies.at(-1)).toBe("https://example.org/story");
});
