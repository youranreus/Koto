import { DatabaseSync } from "node:sqlite";
import { HtmlSnapshots } from "@koto/protocol/html-snapshots";
import { expect, test } from "@playwright/test";
import { startDevServer } from "../dev/vite-server.ts";
import type { View } from "../src/access.ts";
import { readHtmlSnapshot } from "../src/html-snapshot.ts";
import { view } from "./workspace.fixture.ts";

test("a saved page remains interactive through streamed text and expands offline from Hub history", async ({
  page,
}) => {
  test.setTimeout(45000);
  const server = await startDevServer({ port: 0, strictPort: false });
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE coding_sessions(session_id TEXT)");
    const store = new HtmlSnapshots(db);
    const { ref } = store.save("session", "t", {
      title: "示例页面",
      html: '<button onclick="this.textContent=42">计算</button>',
      height: 181,
    });
    let reads = 0;
    await page.exposeFunction(
      "readPage",
      async (request: { sessionId: string; snapshotId: string }) => {
        reads++;
        return {
          kind: "html",
          payload: await readHtmlSnapshot(request, async (offset) =>
            store.chunk({ ...request, offset }),
          ),
        };
      },
    );
    await page.addInitScript(
      ({ view, ref }) => {
        const initial: View = {
          ...view,
          connected: false,
          rows: [view.rows[0]!, { id: "page", kind: "step", htmlSnapshot: ref, text: ref.title }],
        };
        delete initial.workbench;
        Object.assign(window, {
          kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
          koto: {
            files: Reflect.get(window, "readPage"),
            local: async () => initial,
            listen: (notify: (v: View) => void) => {
              Reflect.set(window, "append", () =>
                notify({
                  ...initial,
                  revision: 2,
                  rows: [...initial.rows, { kind: "assistant", id: "next", text: "继续阅读" }],
                }),
              );
              return () => {};
            },
          },
        });
      },
      { view, ref },
    );
    await page.goto(server.url + "/app?desktop=koto");
    const inline = page.locator('[data-html-surface="inline"]');
    const frame = inline.frameLocator("iframe");
    await frame.getByText("计算").click();
    await page.evaluate(() => Reflect.get(window, "append")());
    await expect(page.getByText("继续阅读")).toBeVisible();
    await expect(frame.getByText("42")).toBeVisible();
    await inline.getByRole("button", { name: "展开", exact: true }).click();
    await expect(page.frameLocator("aside iframe").getByText("计算")).toBeVisible();
    expect(reads).toBe(1);
  } finally {
    db.close();
    await server.close();
  }
});
