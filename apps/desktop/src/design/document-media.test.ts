// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { FileRequest, FileResult } from "../file-access.ts";
import { documentLocation, documentMedia } from "./document-media.tsx";
import { RichMarkdown } from "./rich-content.tsx";

it("resolves relative references against the current document, releases image only on unmount", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const target = { targetKey: "key", sessionId: "s", scope: "scope" };
  const files = vi.fn(
    async (_: FileRequest): Promise<FileResult> => ({
      kind: "read",
      document: {
        kind: "image",
        url: "koto-preview://document/id",
        mime: "image/jpeg",
        revision: "v1",
        byteLength: 100,
        path: "notes/a.jpg",
      },
    }),
  );
  const onZoom = vi.fn();
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () =>
    root.render(
      createElement(RichMarkdown, {
        text: "![图](../a.jpg)",
        callbacks: {
          sessionKind: "coding",
          renderMedia: documentMedia(files, target, "/root", onZoom, "notes/day/report.md"),
        },
      }),
    );
  await act(async () => render());
  await act(async () => render());
  expect(files).toHaveBeenCalledOnce();
  expect(files).toHaveBeenCalledWith(
    expect.objectContaining({ ...target, kind: "media", path: "notes/a.jpg" }),
  );
  act(() => host.querySelector("button")?.click());
  expect(onZoom).toHaveBeenCalledWith(
    expect.objectContaining({ src: "koto-preview://document/id" }),
  );
  expect(documentLocation("./x.ts#L8-L9", "/root", "notes/day/report.md")).toMatchObject({
    path: "notes/day/x.ts",
    line: 8,
  });
  act(() => root.unmount());
  expect(files).toHaveBeenLastCalledWith({
    ...target,
    kind: "cancelRead",
    readId: expect.any(String),
  });
});

it.each([
  ["audio", "https://example.org/demo.mp3"],
  ["video", "https://example.org/demo.mp4"],
  ["audio", "/root/.hermes/cache/scratch/preview211/surf.mp3"],
  ["video", "/root/.hermes/cache/scratch/preview211/signal.mp4"],
] as const)(
  "plays verified %s from %s without autoplay, reacquires on retry and releases on unmount",
  async (kind, path) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const target = { targetKey: "key", sessionId: "s", scope: "assistant" };
    const files = vi.fn(
      async (request: FileRequest): Promise<FileResult> => ({
        kind: "read",
        document: {
          kind,
          url: "koto-preview://document/" + crypto.randomUUID(),
          mime: kind + "/mp4",
          revision: "v1",
          byteLength: 100,
          path: "demo",
        },
      }),
    );
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(RichMarkdown, {
          text: `![演示](${path})`,
          callbacks: {
            sessionKind: "assistant",
            renderMedia: documentMedia(files, target, "", undefined),
          },
        }),
      ),
    );
    expect(files).toHaveBeenCalledWith(expect.objectContaining({ ...target, kind: "media", path }));
    const player = host.querySelector(kind);
    expect(player?.controls).toBe(true);
    expect(player?.autoplay).toBe(false);
    expect(player?.preload).toBe("metadata");
    act(() => player!.dispatchEvent(new Event("error")));
    await act(async () => host.querySelector("button")?.click());
    expect(host.querySelector(kind)?.src).not.toBe(player?.src);
    act(() => root.unmount());
    expect(files.mock.calls.map(([req]) => req.kind)).toEqual([
      "media",
      "cancelRead",
      "media",
      "cancelRead",
    ]);
  },
);
