import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { KOTO_TOKENS_CSS } from "@koto/design-tokens/generated";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { fetchPreviewResource } from "./html-network.ts";

const browser = () =>
  process.env.KOTO_HTML_BROWSER ??
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].find((path) => existsSync(path));

const policy = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline' https: http:",
  "style-src 'unsafe-inline' https: http:",
  "img-src https: http: data: blob:",
  "media-src https: http: data: blob:",
  "font-src https: http: data:",
  "connect-src https: http:",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function documentHtml(html: string, theme: string) {
  const source = html.replace(/^\s*<!doctype[^>]*>/i, "");
  const root = /^\s*<html\b[^>]*>/i.exec(source)?.[0] ?? "";
  const rest = source.slice(root.length);
  const head = /^\s*<head\b[^>]*>/i.exec(rest)?.[0] ?? "";
  return `<!DOCTYPE html>${(root || "<html>").replace(/>$/, ` data-theme="${theme}">`)}${head || "<head>"}<style>${KOTO_TOKENS_CSS}
 :where(:root){color-scheme:${theme};--koto-preview-bg:var(--koto-bg-pane);--koto-preview-fg:var(--koto-text-primary);--koto-preview-card:var(--koto-bg-elevated);--koto-preview-border:var(--koto-border-secondary);--koto-preview-btn:var(--koto-bg-workbench-hover)}
 :where(body){background:var(--koto-preview-bg);color:var(--koto-preview-fg);font-family:var(--koto-font-sans)}</style>${rest.slice(head.length)}`;
}

type Reply = { targetId: string; sessionId: string; data: string; result: { value: number } };
type Event = {
  id?: number;
  error?: unknown;
  result: Reply;
  method: string;
  params: {
    requestId: string;
    resourceType: string;
    request: { url: string; method: string; headers: Record<string, string>; postData?: string };
    type: string;
    args: { value?: unknown; description?: string }[];
    exceptionDetails: { exception?: { description?: string }; text: string };
  };
};

// Chrome's debugging pipe is private to this process. The invalid proxy
// and DNS configuration fail closed for requests missed by interception.
export async function inspectPage(
  page: HtmlPreview,
  width: number,
  theme: "light" | "dark",
  missing: Set<string>,
) {
  const executable = browser();
  if (!executable || !existsSync(executable)) return;
  const profile = await mkdtemp(join(tmpdir(), "koto-page-"));
  const chrome = spawn(
    executable,
    [
      "--headless",
      // A disposable profile must not block navigation on a macOS Keychain prompt.
      ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-quic",
      "--proxy-server=http://blocked.invalid:80",
      "--proxy-bypass-list=<-loopback>",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "about:blank",
    ],
    {
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
      env: { HOME: profile, PATH: "/usr/bin:/bin", TMPDIR: profile },
    },
  );
  const input = chrome.stdio[3] as Writable,
    output = chrome.stdio[4] as Readable;
  const cancel = new AbortController();
  const stopped = Promise.withResolvers<never>();
  const fail = () => stopped.reject(Error("预检浏览器未能完成检查。"));
  const timer = setTimeout(fail, 14000);
  chrome.once("error", fail);
  chrome.once("exit", fail);
  input.on("error", fail);
  output.on("error", fail);
  let seq = 0,
    sessionId: string | undefined;
  const waiting = new Map<number, ReturnType<typeof Promise.withResolvers<Reply>>>();
  function send(method: string, params: object = {}) {
    const id = ++seq,
      task = Promise.withResolvers<Reply>();
    waiting.set(id, task);
    input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    return task.promise;
  }
  const origin = `https://${randomUUID()}.invalid`;
  const entry =
    origin + "/" + (page.entry ?? "index.html").split("/").map(encodeURIComponent).join("/");
  const resources = new Map(page.resources?.map((r) => [r.path, r]));
  const errors: string[] = [];
  const loaded = Promise.withResolvers<void>();
  let navigated = false;
  let requests = 0;
  async function serve({ requestId, request, resourceType }: Event["params"]) {
    const { url, method } = request;
    try {
      if (++requests > 128) throw Error();
      const parsed = new URL(url);
      let response: Response;
      if (resourceType === "Document") {
        if (navigated || url !== entry) throw Error();
        navigated = true;
        response = new Response(documentHtml(page.html, theme), {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": policy,
            "Permissions-Policy":
              "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), payment=()",
            "Referrer-Policy": "no-referrer",
            "X-DNS-Prefetch-Control": "off",
          },
        });
      } else if (parsed.origin === origin) {
        const file = resources.get(decodeURIComponent(parsed.pathname.slice(1)));
        if (!file) throw Error();
        response = new Response(Buffer.from(file.base64, "base64"), {
          headers: { "Content-Type": file.mimeType, "Access-Control-Allow-Origin": "*" },
        });
      } else {
        response = await fetchPreviewResource(
          new Request(url, {
            method,
            headers: request.headers,
            signal: cancel.signal,
            ...(request.postData ? { body: request.postData } : {}),
          }),
        );
      }
      if (!response.ok) throw Error();
      const chunks: Buffer[] = [];
      let bytes = 0;
      if (response.body)
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > 50 * 1024 * 1024) throw Error();
          chunks.push(Buffer.from(chunk));
        }
      await send("Fetch.fulfillRequest", {
        requestId,
        responseCode: response.status,
        responseHeaders: Array.from(response.headers, ([name, value]) => ({ name, value })),
        body: Buffer.concat(chunks).toString("base64"),
      });
    } catch {
      if (missing.size < 40) missing.add(url.slice(0, 512));
      await send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    }
  }
  let raw = "";
  output.setEncoding("utf8").on("data", (chunk: string) => {
    raw += chunk;
    if (raw.length > 16 * 1024 * 1024) return fail();
    let n = raw.indexOf("\0");
    while (n !== -1) {
      try {
        const { id, result, error, method, params } = JSON.parse(raw.slice(0, n)) as Event;
        if (id) {
          const task = waiting.get(id);
          if (error) task?.reject(Error("浏览器无法处理页面。"));
          else task?.resolve(result);
          waiting.delete(id);
        } else if (method === "Fetch.requestPaused") void serve(params).catch(fail);
        else if (method === "Page.loadEventFired" && navigated) loaded.resolve();
        else if (
          errors.length < 40 &&
          method === "Runtime.consoleAPICalled" &&
          params.type === "error"
        )
          errors.push(
            params.args
              .map((a) => String(a.value ?? a.description))
              .join(" ")
              .slice(0, 1024),
          );
        else if (errors.length < 40 && method === "Runtime.exceptionThrown")
          errors.push(
            (params.exceptionDetails.exception?.description ?? params.exceptionDetails.text).slice(
              0,
              1024,
            ),
          );
      } catch {
        fail();
      }
      raw = raw.slice(n + 1);
      n = raw.indexOf("\0");
    }
  });
  async function run() {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Fetch.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 640,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: theme }],
    });
    await send("Page.navigate", { url: entry });
    await loaded.promise;
    await delay(160);
    const height = (
      await send("Runtime.evaluate", {
        expression: "Math.ceil(document.body.getBoundingClientRect().bottom)",
        returnByValue: true,
      })
    ).result.value;
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    if (!Number.isSafeInteger(height) || height < 0 || !data || data.length > 3500000)
      throw Error();
    return { height, data, errors, missing: [...missing] };
  }
  try {
    return await Promise.race([run(), stopped.promise]);
  } finally {
    clearTimeout(timer);
    cancel.abort();
    chrome.kill("SIGKILL");
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
