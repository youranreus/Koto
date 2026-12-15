import { randomUUID } from "node:crypto";
import type { WorkspaceDocument } from "@koto/client-core";

export function previewUrl(url: string) {
  return /^koto-preview:\/\/document\/[a-f0-9-]{36}$/.test(url);
}
export class PreviewStore {
  private readonly documents = new Map<
    string,
    { bytes: Buffer<ArrayBuffer>; mime: string; current: () => boolean }
  >();
  publish(
    { base64, ...doc }: Exclude<WorkspaceDocument, { kind: "text" }>,
    current: () => boolean,
  ) {
    if (!/^(application\/pdf|image\/(png|jpeg|gif|webp|heic|heif|avif|bmp|tiff))$/.test(doc.mime))
      throw Error("invalid_preview");
    const url = this.store(Buffer.from(base64, "base64"), doc.mime, current);
    return { ...doc, url };
  }
  publishText(
    { text, ...doc }: Extract<WorkspaceDocument, { kind: "text" }>,
    current: () => boolean,
  ) {
    const url = this.store(Buffer.from(text), "text/plain; charset=utf-8", current);
    return { ...doc, kind: "utf8" as const, url };
  }
  private store(bytes: Buffer<ArrayBuffer>, mime: string, current: () => boolean) {
    const url = `koto-preview://document/${randomUUID()}`;
    this.documents.set(url, { bytes, mime, current });
    setTimeout(() => this.documents.delete(url), 120000).unref();
    while (this.documents.size > 4) this.documents.delete(this.documents.keys().next().value ?? "");
    return url;
  }
  serve({ url, method }: Request): Response {
    const entry = this.documents.get(url);
    if (!entry || method !== "GET" || !entry.current()) return new Response(null, { status: 403 });
    if (entry.mime.startsWith("text/")) this.documents.delete(url);
    return new Response(entry.bytes, {
      headers: {
        "Content-Type": entry.mime,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "koto-app://desktop",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
}
