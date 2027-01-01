import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { z } from "zod";
import { inspectPage } from "./html-preflight.ts";
import {
  collectHtmlResources,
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

export const htmlEnabled = () => (process.env.KOTO_HTML_TOOLS ?? "1") === "1";
export function htmlInstructions(allowFile = false) {
  return [
    "Use Markdown for ordinary answers. For trends, complex explanations or UI proposals, consider an interactive page.",
    "Use responsive CSS such as main{max-width:100%;color:var(--koto-preview-fg)} and inherit the light/dark theme.",
    allowFile
      ? "Call the listed HTML tools directly with complete html or a permitted workspace-relative path (e.g. demo/index.html)."
      : "Call koto with the listed tool name and arguments containing complete html. Supply local assets in resources, never a machine path.",
    'Check with html_preview (e.g. width 390, theme "dark"). Review the screenshot, height, errors and missing resources. If checked is false, report the skipped check. You can still display the page.',
    "Call html_render with the same page, title and optional measured height to save and display it. If unavailable, use fenced code and file links.",
    allowFile
      ? "Reference accessible media as ![image](plot.png), ![audio](voice.mp3), ![video](demo.mp4) or [report](report.pdf)."
      : "Use public HTTPS links for media, e.g. ![image](https://example.org/plot.png), ![audio](https://example.org/voice.mp3), ![video](https://example.org/demo.mp4) or [report](https://example.org/report.pdf). Replace examples with real URLs. Relative file paths have no workspace here.",
  ].join(" ");
}

const common = {
  title: z.string().trim().min(1).max(256),
  html: z.string().min(1),
  height: z.int().positive().max(100000).optional(),
};
const files = z.array(z.strictObject({ path: z.string(), base64: z.string() }));
const render = z.strictObject({ ...common, resources: files.optional() });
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
  const supplied = new Map(
    ("resources" in source ? source.resources : undefined)?.map((r) => [r.path, r.base64]),
  );
  const load: Reader = async (path, limit) => {
    const data = supplied.get(path);
    if (data !== undefined) {
      const bytes = Buffer.from(data, "base64");
      if (bytes.toString("base64") !== data) throw Error("页面资源无效。");
      return bytes;
    }
    if (read) return read(path, limit);
    throw Error("页面引用了无法读取的本地资源。");
  };
  const html =
    "html" in source
      ? source.html
      : new TextDecoder("utf8", { fatal: true }).decode(await load(entry, htmlBodyLimit + 1));
  if (!html.trim()) throw Error("页面内容为空。");
  const resources = await collectHtmlResources(html, entry, load);
  return { title, html, entry, resources, ...(height ? { height } : {}) };
}
const preflight = z.strictObject({
  resources: files.optional(),
  title: common.title.optional(),
  html: common.html.optional(),
  path: file.shape.path.optional(),
  width: z.int().min(160).max(2400).optional(),
  theme: z.enum(["light", "dark"]).optional(),
});
export const htmlTools = (allowFile = false) =>
  htmlEnabled()
    ? [
        {
          name: "html_preview",
          description:
            "Check a complete page before display, returning a screenshot, height and errors when Chromium is available.",
          inputSchema: z.toJSONSchema(
            allowFile ? preflight.omit({ resources: true }) : preflight.omit({ path: true }),
          ),
        },
        {
          name: "html_render",
          description: "Save and display a complete HTML page in this conversation.",
          inputSchema: z.toJSONSchema(
            allowFile
              ? render
                  .omit({ resources: true })
                  .partial({ html: true })
                  .extend({ path: file.shape.path.optional() })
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

export async function previewHtml(input: unknown, read?: Reader) {
  const result = (
    read ? preflight.omit({ resources: true }) : preflight.omit({ path: true })
  ).safeParse(input);
  if (!result.success)
    return { isError: true, content: [{ type: "text", text: "请检查页面、宽度和主题。" }] };
  const { width = 800, theme = "light", title = "HTML", ...source } = result.data;
  try {
    const missing = new Set<string>();
    const page = await prepare({ ...source, title }, async (path, limit) => {
      try {
        if (!read) throw Error();
        return await read(path, limit);
      } catch (error) {
        if (("path" in source && path === source.path) || String(error).includes("MiB"))
          throw error;
        if (missing.size < 40) missing.add(path.slice(0, 512));
        return Buffer.alloc(0);
      }
    });
    const shot = await inspectPage(page, width, theme, missing);
    if (shot) {
      const { data, ...detail } = shot;
      const structuredContent = { checked: true, ...detail };
      return {
        structuredContent,
        content: [
          { type: "text", text: JSON.stringify(structuredContent) },
          { type: "image", mimeType: "image/png", data },
        ],
      };
    }
  } catch (error) {
    const reason =
      error instanceof Error && error.message.endsWith("。")
        ? error.message
        : "页面尚未检查，请检查文件和浏览器后重试。";
    return {
      content: [{ type: "text", text: reason }],
      structuredContent: { checked: false, reason },
    };
  }
  const text = "没有可用的预检浏览器，页面尚未检查。仍可使用 html_render 展示。";
  return { content: [{ type: "text", text }], structuredContent: { checked: false, reason: text } };
}
