import { expect, it } from "vitest";
import { PreviewStore } from "./preview-store.ts";
import { openWebMedia } from "./web-media.ts";

it("serves verified web video through a scoped handle without downloading skipped bytes", async () => {
  const data = Buffer.alloc(1024 * 1024);
  data.write("ftypisom", 4);
  const ranges: string[] = [];
  const url = "https://example.com/demo.mp4?version=2";
  const get = async (request: Request) => {
    expect(request.url).toBe(url);
    const range = request.headers.get("range")!;
    ranges.push(range);
    const [start, end] = range.slice(6).split("-").map(Number) as [number, number];
    return new Response(data.subarray(start, end + 1), {
      status: 206,
      headers: { "Content-Range": "bytes " + start + "-" + end + "/" + data.length },
    });
  };
  const signal = new AbortController().signal;
  const media = await openWebMedia(url, signal, get);
  const store = new PreviewStore();
  const doc = store.stream(media, () => true);
  expect(doc.kind).toBe("video");
  const result = store.serve(new Request(doc.url, { headers: { Range: "bytes=524288-524299" } }));
  expect(result.status).toBe(206);
  expect((await result.arrayBuffer()).byteLength).toBe(12);
  expect(ranges).toEqual(["bytes=0-262143", "bytes=524288-786431"]);
  store.release(doc.url);
  data.fill(0);
  await expect(openWebMedia(url, signal, get)).rejects.toThrow();
  await expect(openWebMedia("http://127.0.0.1/demo.mp4", signal)).rejects.toThrow();
});
