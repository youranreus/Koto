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
  expect(document.querySelector("img")).toBeNull();
  await tick(60000);
  expect(files).toHaveBeenCalledTimes(6);
});
