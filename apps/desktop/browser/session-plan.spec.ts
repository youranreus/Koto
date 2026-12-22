import { expect, test } from "@playwright/test";
import { startDevServer } from "../dev/vite-server.ts";
import type { View } from "../src/access.ts";
import { view } from "./workspace.fixture.ts";

test("会话信息实时跟随主计划，手动滚动暂停跟随，完成后可展开", async ({ page }) => {
  const server = await startDevServer({ port: 0, strictPort: false });
  try {
    await page.addInitScript(
      (initial) =>
        Object.assign(window, {
          kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
          koto: {
            listen: (publish: (v: View) => void) => {
              Object.assign(window, { publish });
              return () => {};
            },
            subscriptionUsage: async () => ({
              status: "ready",
              windows: [
                { id: "primary", windowDurationMins: 300, usedPercent: 23 },
                { id: "weekly", windowDurationMins: 10080, usedPercent: 71 },
              ],
            }),
            system: async () => ({
              metrics: {
                cpuUsagePercent: 12,
                cpuCoreCount: 8,
                memoryUsedBytes: 4294967296,
                memoryTotalBytes: 17179869184,
                memoryUsagePercent: 25,
                diskUsedBytes: 50000000000,
                diskTotalBytes: 500000000000,
                diskUsagePercent: 10,
                diskMountPath: "/",
              },
            }),
            onSystem: () => () => {},
            local: async () => initial,
          },
        }),
      view,
    );
    await page.goto(`${server.url}/app?desktop=koto`);
    const trigger = page.getByRole("button", { name: "会话信息" });
    await trigger.click();
    const panel = page.getByRole("dialog", { name: "会话信息" });
    const title = panel.getByRole("button", { name: /任务进度/ });
    await expect(title).toHaveCount(0);
    await page.keyboard.press("Escape");
    let revision = 1;
    const update = async (index: number) =>
      page.evaluate((v) => (window as unknown as { publish: (v: View) => void }).publish(v), {
        ...view,
        revision: ++revision,
        directory: {
          items: [],
          locations: [
            { machineId: "one", machine: "工作室", online: true, projects: [...view.projects] },
          ],
        },
        harnesses: [{ id: "codex", name: "Codex", models: [{ id: "model", name: "Example" }] }],
        turnActive: index < 14,
        plan: Array.from({ length: 14 }, (_, i) => ({
          step: i === 11 ? `检查${"longname".repeat(15)}` : `任务 ${i + 1}`,
          status: i < index ? "completed" : i === index ? "in_progress" : "pending",
        })),
      } satisfies View);
    await update(10);
    await trigger.click();
    await expect(title).toContainText("10/14", { timeout: 2500 });
    expect((await panel.boundingBox())?.width).toBe(284);
    const list = panel.getByRole("list", { name: "任务进度" });
    await expect(list.getByText("任务 11", { exact: true })).toBeInViewport();
    await list.hover();
    await page.mouse.wheel(0, -600);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
    await update(11);
    await expect(title).toContainText("11/14");
    await expect(list.getByText("任务 1", { exact: true })).toBeInViewport();
    await page.setViewportSize({ width: 440, height: 420 });
    await expect(panel).toBeVisible();
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(panel.getByText("已用 23%")).toBeVisible();
    await panel.getByText(/远程设备/).scrollIntoViewIfNeeded();
    await expect(panel.getByText(/远程设备/)).toBeInViewport();
    await title.scrollIntoViewIfNeeded();
    await update(14);
    await expect(title).toHaveAttribute("aria-expanded", "false");
    await title.click();
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const local: View = {
      ...view,
      remote: false,
      mode: "embedded",
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "model", name: "Example" }] }],
      turnActive: true,
      rows: [
        { id: "u", kind: "user", text: "检查" },
        {
          id: "t:plan:1",
          kind: "step",
          status: "success",
          title: "更新任务进度 · 1/3",
          toolKind: "plan",
          text: "已完成 · 阅读需求",
        },
        { id: "answer", kind: "assistant", text: "继续" },
      ],
      plan: [
        { step: "阅读需求", status: "completed" },
        { step: "执行检查", status: "in_progress" },
        { step: "汇总结果", status: "pending" },
      ],
    };
    const push = (next: View) =>
      page.evaluate((v) => (window as unknown as { publish: (v: View) => void }).publish(v), {
        ...next,
        revision: ++revision,
      });
    await push(local);
    const history = page.getByRole("button", { name: /更新任务进度/ });
    await expect(history).toHaveAttribute("aria-expanded", "false");
    await history.click();
    await expect(page.getByText("已完成 · 阅读需求")).toBeVisible();
    await trigger.click();
    const active = panel.getByRole("img", { name: "进行中" });
    await expect(active).toBeVisible();
    await expect(panel.getByText("已用 71%")).toBeVisible();
    await expect(panel.getByText("CPU")).toBeVisible();
    await expect(panel.getByRole("img", { name: "待处理" })).toBeVisible();
    await push({
      ...local,
      plan: [
        { step: "阅读需求", status: "completed" },
        ...Array.from({ length: 15 }, (_, i) => ({
          step: `检查第${i}项`,
          status: "completed" as const,
        })),
        { step: "执行检查", status: "in_progress" },
      ],
    });
    await expect
      .poll(() => list.evaluate((el) => el.scrollTop), { timeout: 1500 })
      .toBeGreaterThan(100);
    await expect(panel.getByText("执行检查")).toBeInViewport({ timeout: 1200 });
    await push({ ...local, turnActive: false });
    await expect(panel.getByRole("img", { name: "已暂停" })).toBeVisible();
    await push({ ...local, plan: [] });
    await expect(title).toHaveCount(0);
  } finally {
    await server.close();
  }
});
