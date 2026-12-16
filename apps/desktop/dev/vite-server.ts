import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { ElectronStatusTracker } from "./electron-status.ts";

const devDir = import.meta.dirname;
const desktopDir = resolve(devDir, "..");
const repoRoot = resolve(desktopDir, "../..");
const require = createRequire(import.meta.url);

const FROZEN_PROTOTYPES = new Map<string, string>([
  ["/prototypes/koto-design.html", resolve(repoRoot, "docs/design/koto-design.html")],
  [
    "/prototypes/swiftui-97-prototype.html",
    resolve(repoRoot, "docs/design/swiftui-97-prototype.html"),
  ],
]);

export interface DevServerOptions {
  port?: number;
  strictPort?: boolean;
}

export interface DevServerHandle {
  url: string;
  port: number;
  tracker: ElectronStatusTracker;
  vite: ViteDevServer;
  close(): Promise<void>;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > 16_384) throw Error("Body too large");
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

export async function startDevServer(options: DevServerOptions = {}): Promise<DevServerHandle> {
  const tracker = new ElectronStatusTracker();
  const openStreams = new Set<ServerResponse>();
  let boundUrl = "";
  let boundPort = options.port ?? 5173;

  const pdfWorkerPath = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");

  const devPlugin: Plugin = {
    name: "koto-desktop-dev-routes",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "/";
        const parsed = new URL(rawUrl, "http://127.0.0.1");
        const pathname = parsed.pathname;

        if (pathname === "/__koto_dev/health" && req.method === "GET") {
          writeJson(res, 200, {
            ok: true,
            service: "koto-desktop-dev",
            url: boundUrl,
            port: boundPort,
          });
          return;
        }

        if (pathname === "/__koto_dev/status" && req.method === "GET") {
          writeJson(res, 200, {
            ...tracker.snapshot(),
            url: boundUrl,
          });
          return;
        }

        if (pathname === "/__koto_dev/events" && req.method === "GET") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache, no-transform");
          res.setHeader("Connection", "keep-alive");
          res.flushHeaders?.();
          openStreams.add(res);

          const send = () => {
            if (res.writableEnded || res.destroyed) return;
            res.write(
              `event: status\ndata: ${JSON.stringify({ ...tracker.snapshot(), url: boundUrl })}\n\n`,
            );
          };
          send();
          const stop = tracker.subscribe(send);
          const cleanup = () => {
            stop();
            openStreams.delete(res);
          };
          req.on("close", cleanup);
          res.on("close", cleanup);
          return;
        }

        if (pathname === "/__koto_dev/electron/hold" && req.method === "GET") {
          const id = parsed.searchParams.get("id")?.trim();
          const windowsRaw = Number(parsed.searchParams.get("windows") ?? "1");
          if (!id) {
            writeJson(res, 400, { error: "Missing id" });
            return;
          }
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Connection", "keep-alive");
          res.flushHeaders?.();
          res.write(": connected\n\n");
          openStreams.add(res);
          tracker.upsert(id, {
            mode: "desktop:mock",
            windows: Number.isFinite(windowsRaw) ? windowsRaw : 1,
          });

          const cleanup = () => {
            openStreams.delete(res);
            tracker.remove(id);
          };
          req.on("close", cleanup);
          res.on("close", cleanup);
          return;
        }

        if (pathname === "/__koto_dev/electron/state" && req.method === "POST") {
          try {
            const payload = (await readJsonBody(req)) as {
              id?: unknown;
              mode?: unknown;
              windows?: unknown;
            };
            if (typeof payload.id !== "string" || !payload.id.trim()) {
              writeJson(res, 400, { error: "Invalid id" });
              return;
            }
            const windows = typeof payload.windows === "number" ? payload.windows : 1;
            const snapshot = tracker.upsert(payload.id.trim(), {
              mode: "desktop:mock",
              windows,
            });
            writeJson(res, 200, { ...snapshot, url: boundUrl });
          } catch {
            writeJson(res, 400, { error: "Invalid JSON" });
          }
          return;
        }

        if (pathname.startsWith("/prototypes/")) {
          const filePath = FROZEN_PROTOTYPES.get(pathname);
          if (!filePath || req.method !== "GET") {
            res.statusCode = 404;
            res.end("Not Found");
            return;
          }
          try {
            const html = await readFile(filePath, "utf8");
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(html);
          } catch {
            res.statusCode = 404;
            res.end("Prototype Not Found");
          }
          return;
        }

        if (pathname === "/pdf.worker.mjs" && req.method === "GET") {
          const worker = await readFile(pdfWorkerPath);
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/javascript; charset=utf-8");
          res.end(worker);
          return;
        }

        if (pathname === "/app" || pathname === "/app/") {
          req.url = `/app.html${parsed.search}`;
        } else if (pathname === "/review" || pathname === "/review/") {
          req.url = `/review.html${parsed.search}`;
        }

        next();
      });
    },
  };

  const vite = await createServer({
    configFile: false,
    root: devDir,
    appType: "mpa",
    clearScreen: false,
    logLevel: "warn",
    plugins: [react(), devPlugin],
    resolve: {
      dedupe: ["react", "react-dom"],
    },
    optimizeDeps: {
      exclude: ["@koto/design", "@koto/design-tokens"],
    },
    server: {
      host: "127.0.0.1",
      port: options.port ?? 5173,
      strictPort: options.strictPort ?? false,
      fs: {
        allow: [repoRoot],
      },
    },
  });

  await vite.listen();
  const address = vite.httpServer?.address() as AddressInfo | null;
  if (!address || typeof address === "string") {
    await vite.close();
    throw Error("无法获取本地开发服务器端口");
  }
  boundPort = address.port;
  boundUrl = `http://127.0.0.1:${boundPort}`;

  return {
    url: boundUrl,
    port: boundPort,
    tracker,
    vite,
    async close() {
      for (const stream of [...openStreams]) {
        try {
          stream.end();
        } catch {
          // Ignore already closed streams during shutdown.
        }
      }
      openStreams.clear();
      await vite.close();
    },
  };
}
