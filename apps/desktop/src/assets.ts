import { page } from "./access.ts";

const resources = new Map([
  ["koto-app://desktop/pdf.worker.mjs", { file: "pdf.worker.mjs", type: "text/javascript" }],
  [page, { file: "index.html", type: "text/html" }],
  ["koto-app://desktop/boot-theme.js", { file: "boot-theme.js", type: "text/javascript" }],
  ["koto-app://desktop/app.js", { file: "app.js", type: "text/javascript" }],
  ["koto-app://desktop/app.css", { file: "app.css", type: "text/css" }],
]);

const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self'",
  "style-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src koto-html:",
  "frame-ancestors 'none'",
  "connect-src koto-preview://document",
  "media-src koto-preview://document",
  "img-src data: koto-preview://document",
].join("; ");

export function allowsAsset(url: string, method: string) {
  return method === "GET" && resources.has(url);
}

export async function serveAsset(
  { url, method }: Request,
  read: (file: string) => Promise<Uint8Array<ArrayBuffer>>,
): Promise<Response> {
  const resource = resources.get(url);
  if (!resource || !allowsAsset(url, method)) return new Response(null, { status: 403 });
  const content = await read(resource.file);
  const html = resource.type === "text/html";
  const nonce = crypto.randomUUID();
  const body = html
    ? new TextDecoder().decode(content).replace("__KOTO_STYLE_NONCE__", nonce)
    : content;
  return new Response(body, {
    headers: {
      "Content-Type": `${resource.type}; charset=utf-8`,
      "Content-Security-Policy": html
        ? csp.replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`)
        : csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
