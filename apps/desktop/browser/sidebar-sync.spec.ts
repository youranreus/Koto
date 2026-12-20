import { expect, test } from "@playwright/test";
import { startDevServer } from "../dev/vite-server.ts";
import type { View } from "../src/access.ts";
import { view } from "./workspace.fixture.ts";

test("sidebar reflects remote settle and reopen without navigation or polling", async ({
  page,
}) => {
  const server = await startDevServer({ port: 0, strictPort: false });
  try {
    const initial: View = {
      ...view,
      directory: {
        locations: [],
        items: [
          {
            machineId: "one",
            projectId: "repo",
            sessionId: "another",
            title: "后台会话",
            machine: "工作室",
            project: "Koto",
            path: "/repo",
            tool: "Codex",
            settled: false,
            online: true,
            updatedAt: "2026-12-20T00:00:00Z",
          },
        ],
      },
    };
    await page.addInitScript((initial) => {
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          listen: (notify: (next: View) => void) => {
            Object.assign(window, { pushSidebar: notify });
            return () => {};
          },
          system: async () => ({}),
          onSystem: () => () => {},
          local: async () => initial,
        },
      });
    }, initial);
    await page.goto(`${server.url}/app?desktop=koto`);
    const row = page.locator('[data-session-group="进行中"]').getByText("后台会话");
    await expect(row).toBeVisible();
    const push = (settled: boolean, revision: number) =>
      page.evaluate(
        (next) => (window as unknown as { pushSidebar: (view: View) => void }).pushSidebar(next),
        {
          ...initial,
          revision,
          directory: {
            locations: [],
            items: (initial.directory?.items ?? []).map((item) => ({ ...item, settled })),
          },
        },
      );
    await push(true, 2);
    await expect(page.locator('[data-session-group="已完成"]')).toContainText("1");
    await expect(row).toHaveCount(0);
    await push(false, 3);
    await expect(row).toBeVisible();
  } finally {
    await server.close();
  }
});

test("reconnect shows the complete recovered reply on the first change", async ({ page }) => {
  const server = await startDevServer({ port: 0, strictPort: false });
  try {
    const initial: View = {
      ...view,
      sessionEpoch: "epoch",
      rows: [
        { kind: "user", text: "提问", id: "u" },
        { kind: "assistant", text: "开头", id: "turn:reply:0" },
      ],
    };
    await page.addInitScript((initial) => {
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          listen: (notify: (next: View) => void) => {
            Object.assign(window, { pushFrame: notify });
            return () => {};
          },
          system: async () => ({}),
          onSystem: () => () => {},
          local: async () => initial,
        },
      });
    }, initial);
    await page.goto(`${server.url}/app?desktop=koto`);
    await expect(page.getByText("开头", { exact: true })).toBeVisible();
    const first = await page.evaluate(async (initial) => {
      const push = (window as unknown as { pushFrame: (next: View) => void }).pushFrame;
      push({ ...initial, revision: 2, connected: false, detail: "loading" });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const answer = `开头${"中文👩🏽‍💻".repeat(300)}末尾`;
      const changed = new Promise<boolean>((resolve) => {
        const observer = new MutationObserver(() => {
          const body = document.querySelector(".codingTranscript")?.textContent ?? "";
          if (!body.includes("开头中文")) return;
          observer.disconnect();
          resolve(body.includes(answer));
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      push({
        ...initial,
        revision: 3,
        rows: initial.rows.map((row) =>
          row.kind === "assistant" ? { ...row, text: answer } : row,
        ),
      });
      return changed;
    }, initial);
    expect(first).toBe(true);
  } finally {
    await server.close();
  }
});
