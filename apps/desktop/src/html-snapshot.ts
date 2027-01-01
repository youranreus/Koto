import type { HtmlPreview } from "@koto/protocol/html-preview";
import { validateHtmlPreview } from "@koto/transport/html-preview";
import { z } from "zod";

// JSON includes base64 resources and escaped body characters. Enforce decoded
// limits independently after checking the transport envelope.
const chunk = z.object({
  sessionId: z.string(),
  snapshotId: z.string(),
  offset: z.int().nonnegative(),
  size: z
    .int()
    .positive()
    .max(80 * 1024 * 1024),
  data: z.string().max(349528),
});
const page = z.strictObject({
  title: z.string().trim().min(1).max(256),
  html: z.string().min(1),
  height: z.int().positive().optional(),
  entry: z.string().optional(),
  resources: z
    .array(z.strictObject({ path: z.string(), mimeType: z.string(), base64: z.string() }))
    .optional(),
});

export async function readHtmlSnapshot(
  { sessionId, snapshotId }: { sessionId: string; snapshotId: string },
  request: (offset: number) => Promise<unknown>,
) {
  const parts: Buffer[] = [];
  let offset = 0;
  let size: number | undefined;
  do {
    const part = chunk.parse(await request(offset));
    size ??= part.size;
    const bytes = Buffer.from(part.data, "base64");
    if (
      part.sessionId !== sessionId ||
      part.snapshotId !== snapshotId ||
      part.offset !== offset ||
      size !== part.size ||
      bytes.length !== Math.min(size - offset, 256 * 1024) ||
      bytes.toString("base64") !== part.data
    )
      throw Error("invalid_snapshot");
    parts.push(bytes);
    offset += bytes.length;
  } while (offset < size);
  const payload = page.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))),
  ) as HtmlPreview;
  validateHtmlPreview(payload);
  return payload;
}
