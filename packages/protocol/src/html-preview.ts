import { posix } from "node:path";
import { parse as imports, init } from "es-module-lexer";
import { type DefaultTreeAdapterMap, parse } from "parse5";

export interface HtmlResource {
  path: string;
  mimeType: string;
  base64: string;
}

export interface HtmlPreview {
  title: string;
  html: string;
  entry?: string;
  resources?: HtmlResource[];
  height?: number;
}

const types = new Map(
  Object.entries({
    css: "text/css",
    js: "text/javascript",
    mjs: "text/javascript",
    svg: "image/svg+xml",
    gif: "image/gif",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    avif: "image/avif",
    ico: "image/x-icon",
    woff: "font/woff",
    woff2: "font/woff2",
    ttf: "font/ttf",
    otf: "font/otf",
    mp4: "video/mp4",
    webm: "video/webm",
    mp3: "audio/mpeg",
    ogg: "audio/ogg",
    wav: "audio/wav",
    json: "application/json",
  }),
);

function cssLinks(css: string, add: (value: string) => void) {
  for (const m of css.matchAll(
    /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\burl\(\s*|@import\s+(?!url\())(?:"([^"]*)"|'([^']*)'|([^\s)'";]+))/gi,
  )) {
    const link = m[1] ?? m[2] ?? m[3];
    if (link && link !== "url(") add(link);
  }
}

function jsLinks(script: string, add: (value: string) => void) {
  for (const spec of imports(script)[0]) {
    if (spec.n && /^(?:\.{1,2})?\//.test(spec.n)) add(spec.n);
  }
}

export const htmlBodyLimit = 2 * 1024 * 1024;
export const htmlPreviewLimit = 50 * 1024 * 1024;
export function validateHtmlPath(path: string) {
  if (
    !path ||
    path.startsWith("~") ||
    /[\\:\p{Cc}]/u.test(path) ||
    path.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw Error("只能加载项目内的页面资源。");
}

export function validateHtmlPreview({ html, entry = "index.html", resources = [] }: HtmlPreview) {
  validateHtmlPath(entry);
  let size = Buffer.byteLength(html);
  if (size > htmlBodyLimit) throw Error("HTML 内容超过 2 MiB。");
  const seen = new Set([entry]);
  for (const { path, mimeType, base64 } of resources) {
    validateHtmlPath(path);
    if (seen.has(path) || types.get(posix.extname(path).slice(1).toLowerCase()) !== mimeType)
      throw Error("页面资源无效。");
    seen.add(path);
    size += Buffer.byteLength(base64, "base64");
    if (size > htmlPreviewLimit) throw Error("页面和资源总计超过 50 MiB。");
    if (Buffer.from(base64, "base64").toString("base64") !== base64) throw Error("页面资源无效。");
  }
  return size;
}

// The supplied reader must enforce containment after resolving symlinks on the execution machine.
export async function collectHtmlResources(
  html: string,
  entry: string,
  read: (path: string, remaining: number) => Promise<Uint8Array>,
): Promise<HtmlResource[]> {
  let remaining = htmlPreviewLimit - validateHtmlPreview({ html, entry, title: "" });
  await init;
  const pending = new Map<string, string>();
  const resources: HtmlResource[] = [];

  const linksFrom = (file: string) => (value: string) => {
    const url = value.trim().split(/[?#]/)[0];
    if (!url || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) return;
    const path = posix.normalize(
      posix.join(
        url.startsWith("/") ? "" : posix.dirname(file),
        decodeURIComponent(url).replace(/^\/+/, ""),
      ),
    );
    validateHtmlPath(path);
    const mime = types.get(posix.extname(path).slice(1).toLowerCase());
    if (mime) pending.set(path, mime);
  };
  const add = linksFrom(entry);
  const stack: DefaultTreeAdapterMap["node"][] = [parse(html)];
  while (stack.length) {
    const node = stack.pop()!;
    if ("childNodes" in node) for (const child of node.childNodes) stack.push(child);
    if (!("attrs" in node)) continue;
    const attrs = new Map(node.attrs.map((a) => [a.name, a.value]));
    if (["script", "img", "audio", "video", "source", "track"].includes(node.tagName))
      add(attrs.get("src") ?? "");
    if (
      node.tagName === "link" &&
      /^(stylesheet|modulepreload|preload|icon)$/i.test(attrs.get("rel") ?? "")
    )
      add(attrs.get("href") ?? "");
    if (node.tagName === "image" || node.tagName === "use") add(attrs.get("href") ?? "");
    if (node.tagName === "video") add(attrs.get("poster") ?? "");
    if (node.tagName === "img" || node.tagName === "source")
      for (const src of (attrs.get("srcset") ?? "").split(","))
        add(src.trim().split(/\s/)[0] ?? "");
    cssLinks(attrs.get("style") ?? "", add);
    for (const child of node.childNodes) {
      if (!("value" in child)) continue;
      if (node.tagName === "style") cssLinks(child.value, add);
      if (node.tagName === "script" && attrs.get("type") === "module") jsLinks(child.value, add);
    }
  }
  for (const [path, mimeType] of pending) {
    const data = Buffer.from(await read(path, remaining));
    remaining -= data.length;
    if (remaining < 0) throw Error("页面和资源总计超过 50 MiB。");
    resources.push({ path, mimeType, base64: data.toString("base64") });
    if (mimeType === "text/css") cssLinks(data.toString(), linksFrom(path));
    if (mimeType === "text/javascript") jsLinks(data.toString(), linksFrom(path));
  }
  return resources;
}
