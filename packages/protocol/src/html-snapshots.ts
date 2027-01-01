import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  collectHtmlResources,
  type HtmlPreview,
  htmlBodyLimit,
  validateHtmlPath,
  validateHtmlPreview,
} from "./html-preview.ts";

const address = z.object({
  sessionId: z.string().min(1),
  snapshotId: z.string().regex(/^[0-9a-f]{64}$/),
  offset: z.int().nonnegative(),
});
export const chunkSize = 256 * 1024;

export class HtmlSnapshots {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS html_snapshots(session_id TEXT NOT NULL,id TEXT NOT NULL,content BLOB NOT NULL,PRIMARY KEY(session_id,id));
    CREATE TRIGGER IF NOT EXISTS delete_session_html AFTER DELETE ON coding_sessions BEGIN
      DELETE FROM html_snapshots WHERE session_id=OLD.session_id;
    END;`);
  }
  import(sessionId: string, turnId: string, id: string, data: Buffer) {
    const page = z
      .strictObject({
        ...common,
        entry: z.string().optional(),
        resources: z
          .array(z.strictObject({ path: z.string(), mimeType: z.string(), base64: z.string() }))
          .optional(),
      })
      .parse(JSON.parse(data.toString()));
    validateHtmlPreview(page as HtmlPreview);
    this.insert(sessionId, turnId, data, id);
  }
  save(sessionId: string, turnId: string, page: HtmlPreview) {
    validateHtmlPreview(page);
    const data = Buffer.from(JSON.stringify(page));
    const { inserted, snapshotId } = this.insert(sessionId, turnId, data);
    return {
      inserted,
      ref: { snapshotId, title: page.title, ...(page.height ? { height: page.height } : {}) },
    };
  }
  private insert(sessionId: string, turnId: string, data: Buffer, expected?: string) {
    const snapshotId = createHash("sha256")
      .update(JSON.stringify([sessionId, turnId]))
      .update(data)
      .digest("hex");
    if (expected && expected !== snapshotId) throw Error("页面内容不完整。");
    const { changes } = this.db
      .prepare("INSERT OR IGNORE INTO html_snapshots VALUES(?,?,?)")
      .run(sessionId, snapshotId, data);
    return {
      inserted: !!changes,
      snapshotId,
    };
  }
  chunk(input: unknown) {
    const { sessionId, snapshotId, offset } = address.parse(input);
    const row = this.db
      .prepare(
        "SELECT length(content) AS size,substr(content,?,?) AS data FROM html_snapshots WHERE session_id=? AND id=?",
      )
      .get(offset + 1, chunkSize, sessionId, snapshotId);
    if (!row || !(row.data instanceof Uint8Array) || offset >= Number(row.size))
      throw Error("找不到已保存的页面。");
    return {
      sessionId,
      snapshotId,
      offset,
      size: Number(row.size),
      data: Buffer.from(row.data).toString("base64"),
    };
  }
}

export const htmlEnabled = () => process.env.KOTO_HTML_TOOLS === "1";
const common = {
  title: z.string().trim().min(1).max(256),
  html: z.string().min(1),
  height: z.int().positive().max(100000).optional(),
};
const render = z.strictObject(common);
const file = z.strictObject({
  title: common.title,
  height: common.height,
  path: z.string().regex(/\.html?$/i),
});
type Reader = (path: string, limit: number) => Promise<Uint8Array>;
async function prepare(input: unknown, read?: Reader) {
  const result = (read ? z.union([render, file]) : render).safeParse(input);
  if (!result.success) throw Error("请提供页面标题和完整的 HTML 内容。");
  const source = result.data;
  const { title, height } = source;
  const entry = "path" in source ? source.path : "index.html";
  validateHtmlPath(entry);
  const load =
    read ??
    (async () => {
      throw Error("页面引用了无法读取的本地资源。");
    });
  const html =
    "html" in source
      ? source.html
      : new TextDecoder("utf8", { fatal: true }).decode(await load(entry, htmlBodyLimit + 1));
  if (!html.trim()) throw Error("页面内容为空。");
  const resources = await collectHtmlResources(html, entry, load);
  return { title, html, entry, resources, ...(height ? { height } : {}) };
}
export const htmlTools = (allowFile = false) =>
  htmlEnabled()
    ? [
        {
          name: "html_render",
          description: "Save and display a complete HTML page in this conversation.",
          inputSchema: z.toJSONSchema(
            allowFile
              ? render.partial({ html: true }).extend({ path: file.shape.path.optional() })
              : render,
          ),
        },
      ]
    : [];

export async function renderHtml(
  input: unknown,
  publish: (page: HtmlPreview) => { snapshotId: string; title: string; height?: number },
  read?: Reader,
) {
  try {
    const ref = publish(await prepare(input, read));
    return { content: [{ type: "text", text: JSON.stringify(ref) }], structuredContent: ref };
  } catch (error) {
    const text =
      error instanceof Error && error.message.endsWith("。")
        ? error.message
        : "无法保存页面，请检查页面内容后重试。";
    return { isError: true, content: [{ type: "text", text }] };
  }
}
