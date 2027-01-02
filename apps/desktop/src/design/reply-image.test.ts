// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReplyImage, setImageWindow } from "./reply-image.tsx";

it("defers hidden iOS rows, cancels offscreen work and retries on return", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const row = document.createElement("div");
  row.className = "readerRow";
  row.style.visibility = "hidden";
  document.body.append(row);
  const root = createRoot(row);
  const load = vi.fn((_: AbortSignal) => new Promise<string>(() => {}));
  setImageWindow(-50, 50);
  await act(async () =>
    root.render(
      createElement(ReplyImage, { cacheKey: "mobile", load, alt: "截图", onOpen: () => {} }),
    ),
  );
  expect(load).not.toHaveBeenCalled();
  row.style.visibility = "";
  await act(async () => setImageWindow(-50, 50));
  expect(load).toHaveBeenCalledOnce();
  await act(async () => setImageWindow(200, 300));
  expect(load.mock.calls[0]?.[0].aborted).toBe(true);
  await act(async () => setImageWindow(-50, 50));
  expect(load).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  row.remove();
});

import { MobileRow } from "./mobile-reading.tsx";

it("retries transient native failures and cancels the pending bridge request", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const postMessage = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("webkit", { messageHandlers: { replyImage: { postMessage } } });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(MobileRow, {
          row: {
            mode: "coding",
            id: "msg",
            items: [
              {
                kind: "markdown",
                id: "item",
                text: "![图片](a.png)",
                images: [{ id: "id", name: "a.png", offsets: [0] }],
              },
            ],
          },
        }),
      ),
    );
    expect(postMessage).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(600).then(() => {}));
    expect(postMessage).toHaveBeenCalledTimes(2);
    await act(async () => setImageWindow(400, 600));
    expect(postMessage).toHaveBeenLastCalledWith({ cancel: postMessage.mock.calls[1]![0].request });
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("opens iOS user image references in the native gallery without preloading images", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const postMessage = vi.fn().mockResolvedValue("data:image/png;base64,AAAA");
  vi.stubGlobal("webkit", {
    messageHandlers: { replyImage: { postMessage }, reader: { postMessage } },
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    setImageWindow(-50, 50);
    await act(async () =>
      root.render(
        createElement(MobileRow, {
          row: {
            id: "row",
            mode: "assistant",
            user: true,
            text: "查看",
            attachments: [{ kind: "image", name: "a.png", id: "img" }],
          },
        }),
      ),
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(host.querySelector('img[alt="a.png"]')).toBeNull();
    const tag = host.querySelector<HTMLButtonElement>("button.inlineMentionTag");
    expect(tag?.textContent).toBe("a.png");
    act(() => tag?.click());
    expect(postMessage).toHaveBeenCalledWith({
      action: "attachment",
      value: { row: "row", id: "img" },
    });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("routes Markdown images in an iOS file through its native owner and opens the loaded image", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const uri = "data:image/png;base64,AAAA";
  const postMessage = vi.fn().mockResolvedValue(uri);
  vi.stubGlobal("webkit", {
    messageHandlers: { replyImage: { postMessage }, reader: { postMessage } },
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    setImageWindow(-50, 50);
    await act(async () =>
      root.render(
        createElement(MobileRow, { row: { id: "file", mode: "preview", text: "![图](./图.png)" } }),
      ),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ row: "file", src: "./%E5%9B%BE.png" }),
    );
    act(() => host.querySelector("button")?.click());
    expect(postMessage).toHaveBeenCalledWith({ action: "zoom", value: { title: "图", src: uri } });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
