// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { FileBridge } from "../file-access.ts";
import { AttachmentImage } from "./attachment-image.tsx";

it("backs off both renditions and clears the open dialog on a target change", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const dialog = HTMLDialogElement.prototype;
  Object.defineProperty(dialog, "showModal", { configurable: true, value: vi.fn() });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    Reflect.deleteProperty(dialog, "showModal");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const files = vi.fn<FileBridge>();
  const render = async (targetKey: string, online = true) =>
    act(async () =>
      root.render(
        createElement(AttachmentImage, {
          attachment: {
            id: "a",
            name: "img",
            kind: "image",
            image: {
              online,
              version: "v1",
              ratio: 1,
              files,
              target: { targetKey, sessionId: "s", scope: "scope" },
            },
          },
        }),
      ),
    );
  const tick = async (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const response = (uri?: string) => ({ kind: "attachmentImage" as const, uri });
  files
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response("thumb"))
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response("full"))
    .mockResolvedValue({ kind: "error", message: "expired" });
  await render("A", false);
  await tick(60000);
  expect(files).not.toHaveBeenCalled();
  await render("A");
  await tick(500);
  await tick(999);
  expect(files).toHaveBeenCalledTimes(2);
  await tick(1);
  await act(async () => document.querySelector("button")?.click());
  await tick(500);
  expect(document.querySelector("dialog img")?.getAttribute("src")).toBe("full");
  await render("B");
  expect(document.querySelector('dialog, img[src="thumb"], img[src="full"]')).toBeNull();
  await tick(60000);
  expect(files).toHaveBeenCalledTimes(6);
});

it.for([
  ["path", "查看 [01-Koto.png](附件测试/01-Koto.png) [02.txt](附件测试/02.txt)"],
  ["iOS", "查看 [01-Koto.png](koto-attachment://file/a) [02.txt](koto-attachment://file/b)"],
  [
    "duplicate",
    "查看 [别名](koto-attachment://file/a)[别名](koto-attachment://file/a) [记录](koto-attachment://file/b)",
  ],
  ["escaped", "查看 [01-Koto.png](koto-attachment://file/%61) [02.txt](koto-attachment://file/b)"],
] as const)(
  "renders an image once in the prompt and opens the attachment from that tag (%s)",
  async ([_, text], { onTestFinished }) => {
    const { UserMessageBubble } = await import("./message-views.tsx");
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: vi.fn(),
    });
    onTestFinished(async () => {
      await act(async () => root.unmount());
      host.remove();
      Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      vi.unstubAllGlobals();
    });
    const files = vi.fn<FileBridge>().mockImplementation(async (input) => ({
      kind: "attachmentImage",
      uri: input.kind === "attachmentImage" && input.thumbnail ? undefined : "original",
    }));
    await act(async () =>
      root.render(
        createElement(UserMessageBubble, {
          timestampMs: Date.now(),
          text,
          attachments: [
            {
              id: "a",
              kind: "image",
              name: "01-Koto.png",
              image: {
                files,
                version: "v",
                ratio: 1,
                target: { targetKey: "a", sessionId: "s", scope: "scope" },
              },
            },
            { id: "b", kind: "file", name: "02.txt" },
          ],
        }),
      ),
    );
    const body = host.querySelector(".userBubbleBody");
    if (!body) throw Error("missing message");
    expect(body.querySelectorAll(".inlineMentionTag")).toHaveLength(2);
    expect(body.textContent).toBe("查看 01-Koto.png 02.txt");
    expect(files).toHaveBeenCalledTimes(1);
    expect(files).toHaveBeenCalledWith(expect.objectContaining({ id: "a", thumbnail: true }));
    await act(async () => body.querySelector("button")?.click());
    expect(document.querySelector("dialog img")?.getAttribute("src")).toBe("original");
  },
);

it("keeps an unmentioned namesake accessible after the inline mention", async ({
  onTestFinished,
}) => {
  const { UserMessageBubble } = await import("./message-views.tsx");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  await act(async () =>
    root.render(
      createElement(UserMessageBubble, {
        timestampMs: 0,
        text: "读取 [a.txt](one/a.txt)",
        attachments: [
          { id: "1", kind: "file", name: "a.txt" },
          { id: "2", kind: "file", name: "a.txt" },
        ],
      }),
    ),
  );
  expect(host.querySelector(".userBubbleBody")?.textContent).toBe("读取 a.txt a.txt");
});

it("browses images in message order, skips files, retries and saves the selected original", async ({
  onTestFinished,
}) => {
  const { UserMessageBubble } = await import("./message-views.tsx");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: vi.fn(),
  });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  });
  let fail = true;
  const files = vi.fn<FileBridge>().mockImplementation(async (input) => {
    if (input.kind !== "attachmentImage") return { kind: "error", message: "保存失败，请重试" };
    if (input.id === "b" && fail) return { kind: "error", message: "offline" };
    return { kind: "attachmentImage", uri: input.id };
  });
  const image = {
    files,
    target: { targetKey: "A", sessionId: "s", scope: "scope" },
    version: "1",
    ratio: 1,
    thumbnail: false,
  };
  await act(async () =>
    root.render(
      createElement(UserMessageBubble, {
        timestampMs: 0,
        text: "[a](koto-attachment://file/a) [x](koto-attachment://file/x) [b](koto-attachment://file/b)",
        attachments: [
          { id: "c", kind: "image", name: "a.png", image },
          { id: "b", kind: "image", name: "b.heic", image },
          { id: "x", kind: "file", name: "x.txt" },
          { id: "a", kind: "image", name: "a.png", image },
        ],
      }),
    ),
  );
  await act(async () => host.querySelectorAll<HTMLButtonElement>(".inlineMentionTag")[2]?.click());
  const click = async (label: string) =>
    act(async () =>
      document.querySelector<HTMLButtonElement>(`dialog [aria-label="${label}"]`)?.click(),
    );
  expect(document.querySelector("dialog")?.textContent).toContain("2 / 3");
  fail = false;
  await click("重试");
  expect(document.querySelector("dialog img")?.getAttribute("src")).toBe("b");
  await click("上一张");
  expect(document.querySelector("dialog img")?.getAttribute("src")).toBe("a");
  await click("下一张");
  await click("下一张");
  await click("保存图片");
  expect(document.querySelector("dialog [role=alert]")?.textContent).toContain("保存失败");
  expect(document.querySelector(".imageTools [role=alert]")).toBeNull();
  expect(files).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "c", kind: "saveAttachment" }),
  );
});
