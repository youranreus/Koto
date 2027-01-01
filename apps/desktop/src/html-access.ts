import type { HtmlPreview } from "@koto/protocol/html-preview";
export const htmlChannel = "desktop:html";
export type HtmlAction =
  | { kind: "open"; payload: HtmlPreview; theme: "light" | "dark" }
  | { kind: "close"; url: string }
  | { kind: "save"; title: string; html: string };
export type HtmlBridge = (input: HtmlAction) => Promise<string>;
