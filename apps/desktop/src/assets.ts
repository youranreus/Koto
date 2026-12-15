import { page } from "./access.ts";

const resources = new Map([
  ["koto-app://desktop/pdf.worker.mjs", { file: "pdf.worker.mjs", type: "text/javascript" }],
  [page, { file: "index.html", type: "text/html" }],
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
  "frame-ancestors 'none'",
  "connect-src koto-preview://document",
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
  const body = await read(resource.file);
  return new Response(body, {
    headers: {
      "Content-Type": `${resource.type}; charset=utf-8`,
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
