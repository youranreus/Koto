import { readFile } from "node:fs/promises";
import type { View } from "../src/access.ts";
import { serveAsset } from "../src/assets.ts";
import { defaultLayout } from "../src/layout.ts";

export const view: View = {
  mode: "remote",
  remote: true,
  targetKey: "desktop",
  revision: 1,
  hubStatus: "connected",
  machineId: "one",
  machines: [{ machineId: "one", local: false, connected: true, name: "工作室" }],
  projects: [{ id: "repo", name: "Koto", path: "/workspace/koto" }],
  projectId: "repo",
  sessionId: "session",
  session: { title: "恢复工作台", cwd: "/workspace/worktrees/sidebar" },
  connected: true,
  pending: false,
  detail: "ready",
  harnesses: [],
  rows: [
    { kind: "user", text: "切换会话后，请保留我打开的页签。", id: "1" },
    {
      kind: "assistant",
      text: "固定的页签会按原来的顺序恢复，临时预览只在当前会话中保留。",
      id: "2",
    },
  ],
  workbench: { scope: "e".repeat(64), layout: defaultLayout() },
};
export async function serveWorkspace(page: import("@playwright/test").Page) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://desktop.invalid") return route.abort();
    const response = await serveAsset(new Request(`koto-app://desktop${url.pathname}`), (name) =>
      readFile(
        name === "app.js" || name === "app.css"
          ? `dist/legacy/${name}`
          : `dist/app/renderer/${name}`,
      ),
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
}
