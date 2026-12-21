import { expect, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { defaultLayout, type WorkspaceLayout } from "../src/layout.ts";
import { serveWorkspace, view } from "./workspace.fixture.ts";

function buildFileFixtureView(layoutOverride?: Partial<WorkspaceLayout>): View {
  return {
    ...view,
    remote: false,
    workbench: {
      scope: "e".repeat(64),
      layout: {
        ...defaultLayout(),
        right: { size: 480, mode: "split" },
        ...layoutOverride,
      },
    },
  };
}

async function mountWorkbench(
  page: import("@playwright/test").Page,
  initial: View,
  options?: { delayReadPath?: string },
) {
  await serveWorkspace(page);
  await page.addInitScript(
    ({ initial, delayReadPath }) => {
      const reads: string[] = [];
      const cancels: string[] = [];
      const drafts: string[] = [];
      const sent: string[] = [];
      const copied: string[] = [];
      Object.assign(window, {
        reads,
        cancels,
        drafts,
        sent,
        copied,
        koto: {
          copy: async (text: string) => {
            if (copied.length) throw Error("denied");
            copied.push(text);
          },
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async (intent: import("../src/access.ts").Intent) => {
            if (intent.kind === "draft") drafts.push(intent.prompt);
            if (intent.kind === "prompt" || intent.kind === "send") sent.push(intent.prompt);
            return { ...initial, revision: ++initial.revision };
          },
          files: async (request: import("../src/file-access.ts").FileRequest) => {
            if (request.kind === "cancelRead") {
              cancels.push(request.readId);
              return { kind: "cancelled" };
            }
            if (request.kind === "list") {
              if (request.path === ".") {
                return {
                  kind: "list",
                  entries: [
                    { name: "docs", directory: true },
                    { name: "README.md", directory: false },
                    { name: "alpha.ts", directory: false },
                    { name: "beta.ts", directory: false },
                    { name: "gamma.ts", directory: false },
                  ],
                };
              }
              return {
                kind: "list",
                entries: [{ name: "guide.md", directory: false }],
              };
            }
            if (request.kind === "read") {
              reads.push(request.path);
              if (delayReadPath && request.path === delayReadPath) {
                await new Promise<void>((resolve) =>
                  Object.assign(window, { releaseDelayedRead: resolve }),
                );
              }
              const text = request.path.endsWith(".md")
                ? `# ${request.path}\n\n第一段说明文字。\n\n搜索关键字 target-token 在这里。\n\n${"补充段落。\n\n".repeat(40)}`
                : Array.from(
                    { length: 40 },
                    (_, i) => `export const line${i + 1} = "${request.path}:${i + 1}";`,
                  ).join("\n");
              return {
                kind: "read",
                document: {
                  kind: "text",
                  path: request.path,
                  text,
                  revision: `rev-${request.path}`,
                  byteLength: new TextEncoder().encode(text).length,
                },
              };
            }
            return { kind: "search", matches: [], truncated: false };
          },
        },
      });
    },
    { initial, delayReadPath: options?.delayReadPath },
  );
  await page.goto("https://desktop.invalid/index.html");
}

test("pinning, copying and batch closing tabs preserve the terminal", async ({ page }) => {
  await mountWorkbench(
    page,
    buildFileFixtureView({
      pinned: ["file:a", "terminal:1", "file:b", "file:c"],
      selected: "file:b",
      files: [
        { id: "file:a", history: [{ path: "alpha.ts", line: 1 }], index: 0 },
        { id: "file:b", history: [{ path: "beta.ts", line: 1 }], index: 0 },
        { id: "file:c", history: [{ path: "gamma.ts", line: 1 }], index: 0 },
      ],
    }),
  );

  const tabbar = page.locator("[data-workbench-tabbar]");
  await expect(tabbar).toBeVisible();
  await expect(page.getByRole("button", { name: "固定页签" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "向左移动" })).toHaveCount(0);

  const addBtn = tabbar.getByRole("button", { name: "打开工具", exact: true });
  const maxBtn = tabbar.getByRole("button", { name: "最大化工作台", exact: true });
  const collapseBtn = tabbar.getByRole("button", { name: "收起工作台", exact: true });
  await expect(addBtn).toBeVisible();
  await expect(maxBtn).toBeVisible();
  await expect(collapseBtn).toBeVisible();
  const betaTab = page.getByRole("tab", { name: "beta.ts" });
  const alphaTab = page.getByRole("tab", { name: "alpha.ts" });
  const closeBeta = page.getByRole("button", { name: "关闭 beta.ts", exact: true });
  await betaTab.hover();
  await closeBeta.click({ trial: true });

  await page.getByRole("button", { name: "打开 README.md", exact: true }).click();
  const readmeTab = page.getByRole("tab", { name: "README.md" });
  await expect(readmeTab).toHaveAttribute("data-ephemeral", "true");
  await readmeTab.dblclick();
  await expect(readmeTab).not.toHaveAttribute("data-ephemeral", "true");

  // 4. Right-click menu: 复制路径, 取消固定, 关闭右侧 (preserves terminal)
  await alphaTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制路径" }).click();
  expect(await page.evaluate(() => Reflect.get(window, "copied"))).toEqual(["alpha.ts"]);

  await expect(page.getByText("已复制路径")).toBeVisible();
  await alphaTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制路径" }).click();
  await expect(page.getByText("无法复制路径。")).toBeVisible();

  // Middle-click beta.ts closes it and selects right neighbor (gamma.ts)
  await betaTab.click();
  await betaTab.click({ button: "middle" });
  await expect(page.getByRole("tab", { selected: true })).toHaveText("gamma.ts");

  // Close right of alpha.ts: removes gamma.ts & README.md, preserves terminal:1
  await alphaTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭右侧" }).click();
  await expect(page.getByRole("tab")).toHaveText(["alpha.ts", "终端"]);

  // Close all: preserves terminal:1
  await alphaTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭全部" }).click();
  await expect(page.getByRole("tab")).toHaveText(["终端"]);

  // Closing the last terminal tab directly leaves empty state with 「打开工具」
  const termTab = page.getByRole("tab", { name: "终端" });
  await termTab.hover();
  await page.getByRole("button", { name: "关闭 终端", exact: true }).click();
  await expect(page.getByRole("tab")).toHaveCount(0);
  const empty = page.locator("[data-workbench-empty]");
  await expect(empty).toBeVisible();
  await expect(empty.getByRole("button", { name: "打开工具" })).toBeVisible();
});

test("narrow workbench moves file modes into the menu and keeps preview behind the tree", async ({
  page,
}) => {
  // Start with 1280 viewport and 480pt workbench + README.md open
  await mountWorkbench(
    page,
    buildFileFixtureView({
      right: { size: 480, mode: "split" },
      pinned: ["file:readme"],
      selected: "file:readme",
      files: [{ id: "file:readme", history: [{ path: "README.md", line: 1 }], index: 0 }],
    }),
  );

  const fileToolbar = page.locator("[data-file-toolbar]");
  await expect(fileToolbar).toBeVisible();

  // Markdown defaults to preview
  await expect(page.locator("[data-file-preview]")).toBeVisible();

  const treeDivider = page.getByRole("separator", { name: "文件树" });
  await expect(treeDivider).toBeVisible();
  await expect(fileToolbar.locator("[data-mode-toggle]")).toBeVisible();

  // At 960pt workbench width (wide viewport): side-by-side tree & inline toggle stay visible
  await page.setViewportSize({ width: 1680, height: 800 });
  const workbenchDivider = page.getByRole("separator", { name: "工作台" });
  await expect(workbenchDivider).toHaveAttribute("aria-valuemax", "1052");
  // Resize workbench to 960 via keyboard / drag or check 479/340 by resizing divider
  const wbBox = await workbenchDivider.boundingBox();
  if (!wbBox) throw Error("Missing workbench divider");
  // Drag left by 480px so workbench goes from 480 -> 960
  await page.mouse.move(wbBox.x + 2, wbBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(wbBox.x + 2 - 480, wbBox.y + 40);
  await page.mouse.up();
  await expect(workbenchDivider).toHaveAttribute("aria-valuenow", "960");
  await expect(treeDivider).toBeVisible();
  await expect(fileToolbar.locator("[data-mode-toggle]")).toBeVisible();

  // Now shrink workbench to 479pt: tree becomes overlay, mode toggle collapses into More menu
  const wbBox960 = await workbenchDivider.boundingBox();
  if (!wbBox960) throw Error("Missing workbench divider at 960");
  await page.mouse.move(wbBox960.x + 2, wbBox960.y + 40);
  await page.mouse.down();
  await page.mouse.move(wbBox960.x + 2 + 481, wbBox960.y + 40);
  await page.mouse.up();
  await expect(workbenchDivider).toHaveAttribute("aria-valuenow", "479");
  await expect(treeDivider).toHaveCount(0);
  await expect(fileToolbar.locator("[data-mode-toggle]")).toHaveCount(0);

  // Narrow screen puts preview/source toggle inside 「更多操作」 menu
  await fileToolbar.getByRole("button", { name: "更多操作" }).click();
  await expect(page.getByRole("menuitem", { name: "切换到源码" })).toBeVisible();
  await page.keyboard.press("Escape");

  await fileToolbar.getByRole("button", { name: "显示目录" }).click();
  const overlay = page.locator("[data-tree-overlay]");
  await expect(overlay).toBeVisible();
  await expect(page.locator("[data-file-preview]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);

  // Click backdrop also dismisses overlay at 340pt workbench width
  const wbBox479 = await workbenchDivider.boundingBox();
  if (!wbBox479) throw Error("Missing workbench divider at 479");
  await page.mouse.move(wbBox479.x + 2, wbBox479.y + 40);
  await page.mouse.down();
  await page.mouse.move(wbBox479.x + 2 + 139, wbBox479.y + 40);
  await page.mouse.up();
  await expect(workbenchDivider).toHaveAttribute("aria-valuenow", "340");
  await fileToolbar.getByRole("button", { name: "显示目录" }).click();
  await expect(overlay).toBeVisible();
  await page.locator("[data-tree-backdrop]").click({ position: { x: 10, y: 10 } });
  await expect(overlay).toHaveCount(0);
});

test("narrow overlay does not cancel an in-flight document read", async ({ page }) => {
  await mountWorkbench(
    page,
    buildFileFixtureView({
      right: { size: 420, mode: "split" },
      pinned: ["file:slow"],
      selected: "file:slow",
      files: [{ id: "file:slow", history: [{ path: "alpha.ts", line: 1 }], index: 0 }],
    }),
    { delayReadPath: "alpha.ts" },
  );

  await expect(page.getByText("正在打开文件…")).toBeVisible();
  // Open and close narrow overlay while read is pending
  await page.getByRole("button", { name: "显示目录" }).click();
  await expect(page.locator("[data-tree-overlay]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-tree-overlay]")).toHaveCount(0);
  // Zero cancelRead calls, and releasing read completes normally
  expect(await page.evaluate(() => Reflect.get(window, "cancels"))).toEqual([]);
  await page.evaluate(() => Reflect.get(window, "releaseDelayedRead")());
  await expect(page.getByText('export const line1 = "alpha.ts:1";')).toBeVisible();
});

test("Find enters source from Markdown preview, history restores mode, and tree + source quotes append to draft without sending and unmaximize workbench", async ({
  page,
}) => {
  await mountWorkbench(
    page,
    buildFileFixtureView({
      right: { size: 520, mode: "split" },
      pinned: ["file:readme"],
      selected: "file:readme",
      files: [{ id: "file:readme", history: [{ path: "README.md", line: 1 }], index: 0 }],
    }),
  );

  // Pre-fill draft in conversation composer
  const editor = page.locator("[data-lexical-editor]");
  await editor.fill("已有草稿内容");

  // Markdown starts in preview; clicking Find automatically enters source mode
  await expect(page.locator("[data-file-preview]")).toBeVisible();
  await page.getByRole("button", { name: "查找", exact: true }).click();
  await expect(page.locator("[data-file-preview]")).toHaveCount(0);
  await expect(page.getByLabel("在文件中查找")).toBeVisible();

  // Maximize workbench, then quote via directory right-click -> unmaximizes & appends to draft without sending
  await page.getByRole("button", { name: "最大化工作台", exact: true }).click();
  await expect(editor).toBeHidden();
  await page.getByRole("button", { name: "打开 docs", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "引用目录" }).click();
  await expect(editor).toBeVisible();
  await expect(editor).toContainText("已有草稿内容");
  await expect(editor).toContainText("[docs](docs/)");
  expect(await page.evaluate(() => Reflect.get(window, "sent"))).toEqual([]);

  // Open alpha.ts, click line number 2, Shift+click line number 4, click 「引用追问」 while maximized
  await page.getByRole("button", { name: "打开 alpha.ts", exact: true }).click();
  await expect(page.getByText('export const line2 = "alpha.ts:2";')).toBeVisible();
  await page.getByRole("button", { name: "最大化工作台", exact: true }).click();
  await expect(editor).toBeHidden();

  const gutters = page.locator(".cm-lineNumbers .cm-gutterElement");
  await gutters.filter({ hasText: /^2$/ }).click();
  await gutters.filter({ hasText: /^4$/ }).click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "引用追问", exact: true }).click();

  // Unmaximized, original draft preserved, code quote with line numbers appended, never auto-sent
  await expect(editor).toBeVisible();
  await expect(editor).toContainText("已有草稿内容");
  await expect(editor).toContainText("[alpha.ts#L2-L4](alpha.ts#L2-L4)");
  await expect(editor).toContainText('export const line2 = "alpha.ts:2";');
  await expect(editor).toContainText('export const line4 = "alpha.ts:4";');
  expect(await page.evaluate(() => Reflect.get(window, "sent"))).toEqual([]);
});
