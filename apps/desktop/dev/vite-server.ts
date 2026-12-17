import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { DevDiagnosticsStore, type ElectronDiagnosticsReport } from "./dev-diagnostics.ts";
import { ElectronStatusTracker } from "./electron-status.ts";
import { buildScenarioUrl, isScenarioId } from "./mock-scenarios.ts";
import { isThemeMode } from "./theme.ts";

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
  diagnostics: DevDiagnosticsStore;
  vite: ViteDevServer;
  close(): Promise<void>;
}

async function readJsonBody(req: IncomingMessage, maxBytes = 16_384): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) throw Error("Body too large");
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

function parseElectronMode(raw: unknown): "desktop:mock" | "desktop:dev" {
  return raw === "desktop:dev" ? "desktop:dev" : "desktop:mock";
}

async function handleDevApiRoute(
  req: IncomingMessage,
  res: ServerResponse,
  parsed: URL,
  tracker: ElectronStatusTracker,
  diagnostics: DevDiagnosticsStore,
  openStreams: Set<ServerResponse>,
  holdStreams: Map<string, ServerResponse>,
  getServerInfo: () => { url: string; port: number },
): Promise<boolean> {
  const { pathname } = parsed;
  const info = getServerInfo();

  if (pathname === "/__koto_dev/health" && req.method === "GET") {
    writeJson(res, 200, {
      ok: true,
      service: "koto-desktop-dev",
      url: info.url,
      port: info.port,
    });
    return true;
  }

  if (pathname === "/__koto_dev/status" && req.method === "GET") {
    writeJson(res, 200, { ...tracker.snapshot(), url: info.url });
    return true;
  }

  if (pathname === "/__koto_dev/diagnostics" && req.method === "GET") {
    writeJson(res, 200, diagnostics.snapshot());
    return true;
  }

  if (pathname === "/__koto_dev/events" && req.method === "GET") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    openStreams.add(res);

    const sendStatus = () => {
      if (res.writableEnded || res.destroyed) return;
      res.write(
        `event: status\ndata: ${JSON.stringify({ ...tracker.snapshot(), url: getServerInfo().url })}\n\n`,
      );
    };
    const sendDiagnostics = () => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: diagnostics\ndata: ${JSON.stringify(diagnostics.snapshot())}\n\n`);
    };
    sendStatus();
    sendDiagnostics();
    const stopStatus = tracker.subscribe(sendStatus);
    const stopDiag = diagnostics.subscribe(sendDiagnostics);
    const cleanup = () => {
      stopStatus();
      stopDiag();
      openStreams.delete(res);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    return true;
  }

  if (pathname === "/__koto_dev/electron/hold" && req.method === "GET") {
    const id = parsed.searchParams.get("id")?.trim();
    const mode = parseElectronMode(parsed.searchParams.get("mode"));
    const windowsRaw = Number(parsed.searchParams.get("windows") ?? "1");
    if (!id) {
      writeJson(res, 400, { error: "Missing id" });
      return true;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write(": connected\n\n");
    openStreams.add(res);
    holdStreams.set(id, res);
    tracker.upsert(id, {
      mode,
      windows: Number.isFinite(windowsRaw) ? windowsRaw : 1,
    });
    diagnostics.recordServerLog("info", "runner", `Electron 窗口已连接（模式：${mode}）`);

    const cleanup = () => {
      openStreams.delete(res);
      if (holdStreams.get(id) === res) {
        holdStreams.delete(id);
      }
      tracker.remove(id);
      diagnostics.removeElectron(id);
      diagnostics.recordServerLog("info", "runner", `Electron 窗口已断开（模式：${mode}）`);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    return true;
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
        return true;
      }
      const windows = typeof payload.windows === "number" ? payload.windows : 1;
      const mode = parseElectronMode(payload.mode);
      // Only update an active hold-registered instance so late close notifications never resurrect it.
      const snapshot = tracker.update(payload.id.trim(), {
        mode,
        windows,
      });
      writeJson(res, 200, { ...snapshot, url: info.url });
    } catch {
      writeJson(res, 400, { error: "Invalid JSON" });
    }
    return true;
  }

  if (pathname === "/__koto_dev/electron/diagnostics" && req.method === "POST") {
    try {
      const payload = (await readJsonBody(req, 131_072)) as {
        id?: unknown;
        report?: ElectronDiagnosticsReport;
      };
      const id = typeof payload.id === "string" ? payload.id.trim() : "";
      if (!id || !payload.report || typeof payload.report !== "object") {
        writeJson(res, 400, { error: "Invalid diagnostics payload" });
        return true;
      }
      if (!holdStreams.has(id)) {
        writeJson(res, 200, diagnostics.snapshot());
        return true;
      }
      const snapshot = diagnostics.updateElectron(id, payload.report);
      writeJson(res, 200, snapshot);
    } catch {
      writeJson(res, 400, { error: "Invalid JSON" });
    }
    return true;
  }

  if (pathname === "/__koto_dev/electron/navigate" && req.method === "POST") {
    try {
      const payload = (await readJsonBody(req)) as { scenario?: unknown; theme?: unknown };
      if (payload.scenario !== undefined && !isScenarioId(payload.scenario)) {
        writeJson(res, 400, { error: "Invalid scenario" });
        return true;
      }
      if (payload.theme !== undefined && !isThemeMode(payload.theme)) {
        writeJson(res, 400, { error: "Invalid theme" });
        return true;
      }
      const scenario = payload.scenario ?? "default";
      const theme = payload.theme;
      const targetUrl = `${info.url}${buildScenarioUrl("/app", {
        scenario,
        ...(theme ? { theme } : {}),
      })}`;
      let delivered = 0;
      for (const stream of holdStreams.values()) {
        if (stream.writableEnded || stream.destroyed) continue;
        stream.write(`event: navigate\ndata: ${JSON.stringify({ url: targetUrl })}\n\n`);
        delivered += 1;
      }
      writeJson(res, 200, { ok: true, delivered, url: targetUrl });
    } catch {
      writeJson(res, 400, { error: "Invalid JSON" });
    }
    return true;
  }

  return false;
}

async function handleStaticDevAsset(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  pdfWorkerPath: string,
): Promise<boolean> {
  if (pathname.startsWith("/prototypes/")) {
    const filePath = FROZEN_PROTOTYPES.get(pathname);
    if (!filePath || req.method !== "GET") {
      res.statusCode = 404;
      res.end("Not Found");
      return true;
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
    return true;
  }

  if (pathname === "/pdf.worker.mjs" && req.method === "GET") {
    const worker = await readFile(pdfWorkerPath);
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.end(worker);
    return true;
  }

  return false;
}

export async function startDevServer(options: DevServerOptions = {}): Promise<DevServerHandle> {
  const tracker = new ElectronStatusTracker();
  const diagnostics = new DevDiagnosticsStore();
  const openStreams = new Set<ServerResponse>();
  const holdStreams = new Map<string, ServerResponse>();
  let boundUrl = "";
  let boundPort = options.port ?? 5173;
  const pdfWorkerPath = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");

  const devPlugin: Plugin = {
    name: "koto-desktop-dev-routes",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
        if (
          await handleDevApiRoute(
            req,
            res,
            parsed,
            tracker,
            diagnostics,
            openStreams,
            holdStreams,
            () => ({
              url: boundUrl,
              port: boundPort,
            }),
          )
        ) {
          return;
        }
        if (await handleStaticDevAsset(req, res, parsed.pathname, pdfWorkerPath)) {
          return;
        }
        if (parsed.pathname === "/app" || parsed.pathname === "/app/") {
          req.url = `/app.html${parsed.search}`;
        } else if (parsed.pathname === "/review" || parsed.pathname === "/review/") {
          req.url = `/review.html${parsed.search}`;
        } else if (parsed.pathname === "/design" || parsed.pathname === "/design/") {
          req.url = `/design.html${parsed.search}`;
        } else if (parsed.pathname === "/design-system" || parsed.pathname === "/design-system/") {
          req.url = `/design-system.html${parsed.search}`;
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
    diagnostics,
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
      holdStreams.clear();
      await vite.close();
    },
  };
}
