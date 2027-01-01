import { randomUUID } from "node:crypto";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { validateHtmlPreview } from "@koto/transport/html-preview";
import { buildSandboxedHtmlDocument, htmlPolicy } from "./design/workbench-state.ts";

export class HtmlStore {
  private pages = new Map<
    string,
    { url: string; html: string; assets: Map<string, { mimeType: string; base64: string }> }
  >();
  open(payload: HtmlPreview, theme: "light" | "dark") {
    validateHtmlPreview(payload);
    const origin = "koto-html://" + randomUUID();
    const url =
      origin + "/" + (payload.entry ?? "index.html").split("/").map(encodeURIComponent).join("/");
    const assets = new Map(payload.resources?.map((resource) => [resource.path, resource]));
    this.pages.set(origin, {
      url,
      assets,
      html: buildSandboxedHtmlDocument(payload.html, theme, origin),
    });
    return url;
  }
  close(url: string) {
    if (this.isPage(url)) this.pages.delete(url.split("/", 3).join("/"));
  }
  clear() {
    this.pages.clear();
  }
  isPage(url: string) {
    return this.pages.get(url.split("/", 3).join("/"))?.url === url;
  }
  allows(frame: string, url: string, type: string) {
    if (!this.isPage(frame.split("#")[0] ?? "") || type === "mainFrame" || type === "subFrame")
      return false;
    return url.startsWith(frame.split("/", 3).join("/") + "/") || /^https?:\/\//.test(url);
  }
  serve(request: Request) {
    const url = new URL(request.url);
    const origin = "koto-html://" + url.host;
    const page = this.pages.get(origin);
    if (!page || request.method !== "GET") return new Response(null, { status: 403 });
    const headers = new Headers({
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Access-Control-Allow-Origin": "*",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    if (request.url === page.url) {
      headers.set("Content-Type", "text/html; charset=utf-8");
      headers.set(
        "Content-Security-Policy",
        htmlPolicy(origin) + "; sandbox allow-scripts; frame-ancestors koto-app://desktop",
      );
      headers.set(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), payment=()",
      );
      return new Response(page.html, { headers });
    }
    const resource = page.assets.get(decodeURIComponent(url.pathname.slice(1)));
    if (!resource) return new Response(null, { status: 404 });
    headers.set("Content-Type", resource.mimeType);
    return new Response(Buffer.from(resource.base64, "base64"), { headers });
  }
}
