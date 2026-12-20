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
