import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { type MindConnectorFrame, mindHubFrameSchema } from "@koto/protocol";
import { isLoopbackHostname } from "@koto/transport";
import WebSocket from "ws";
import { adapterInfo, discover, openHermes } from "./hermes/adapter.ts";
import { install } from "./hermes/context.ts";

const dir = join(homedir(), ".koto-pa");
const file = join(dir, "connection.json");
type Target = { url: string; base: string; profile: string };
type Pair = Target & { code: string };
type Binding = Target & { token: string; bindingId: string; sessionId: string; stored?: string };

export function readBinding(): Binding | undefined {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}
function save(binding: Binding) {
  const tmp = `${file}.${randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(binding), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
}
export function hubUrl(raw: string) {
  const url = new URL(raw);
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "http:") url.protocol = "ws:";
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "wss:" || (url.protocol === "ws:" && isLoopbackHostname(url.hostname)))
  )
    throw new Error("请使用 HTTPS 或 WSS 地址");
  url.pathname = `${url.pathname.replace(/\/$/, "")}/mind`;
  return url.href;
}

function exchange(
  url: string,
  auth: MindConnectorFrame,
  onFrame: (
    frame: ReturnType<typeof mindHubFrameSchema.parse>,
    send: (data: MindConnectorFrame) => void,
  ) => void,
) {
  const ws = new WebSocket(url, { handshakeTimeout: 10000, maxPayload: 72 * 1024 * 1024 });
  const closed = Promise.withResolvers<number>();
  const timer = setTimeout(() => ws.terminate(), 15000);
  let alive = true;
  const heartbeat = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, 20000);
  ws.on("pong", () => {
    alive = true;
  });
  ws.on("error", () => ws.terminate());
  const send = (frame: MindConnectorFrame) => ws.send(JSON.stringify(frame));
  ws.on("open", () => send(auth));
  ws.on("message", (data) => {
    try {
      const frame = mindHubFrameSchema.parse(JSON.parse(data.toString()));
      if (frame.type === "ready") clearTimeout(timer);
      onFrame(frame, send);
    } catch {
      ws.terminate();
    }
  });
  ws.on("close", (code) => {
    clearTimeout(timer);
    clearInterval(heartbeat);
    closed.resolve(code);
  });
  return { closed: closed.promise, stop: () => ws.terminate() };
}

const resume = (token: string): MindConnectorFrame => ({
  type: "resume",
  token,
  capabilities: adapterInfo.capabilities,
});
export async function disconnect(binding: Binding) {
  const socket = exchange(binding.url, resume(binding.token), (frame, send) => {
    if (frame.type === "ready") send({ type: "disconnect" });
  });
  const timer = setTimeout(socket.stop, 15000);
  const code = await socket.closed;
  clearTimeout(timer);
  if (code !== 1000 && code !== 4401) throw new Error("解除配对失败，请检查 Hub 连接后重试");
  if (readBinding()?.token === binding.token) rmSync(file, { force: true });
}
function marker(binding: Binding) {
  return join(dir, `online-${encodeURIComponent(binding.bindingId)}`);
}
export function online(binding: Binding) {
  try {
    const pid = Number(readFileSync(marker(binding), "utf8"));
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Keep ownership during reconnects. The OS releases SQLite's advisory lock even
// on SIGKILL. A replacement pairing uses a fresh binding and a different lock.
function claim(binding: Binding) {
  const lock = new DatabaseSync(join(dir, `worker-${encodeURIComponent(binding.bindingId)}.db`));
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch {
    lock.close();
    throw new Error("连接程序已在运行");
  }
}
export async function serve(target: Pair | Binding) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let binding = "token" in target ? target : undefined;
  let lock = binding ? claim(binding) : undefined;
  let stop = () => {};
  let adapter: Awaited<ReturnType<typeof openHermes>> | undefined;
  try {
    let backoff = 500;
    while (!binding || readBinding()?.token === binding.token) {
      let check: NodeJS.Timeout | undefined;
      try {
        if (!adapter) {
          const candidate = await discover(adapterInfo.id, target.profile, target.base);
          if (!binding) {
            await install(candidate.home);
            await candidate.control.reloadPlugins(candidate.home);
          }
          adapter = await openHermes(candidate, () => {
            adapter = undefined;
            stop();
          });
        }
        const auth: MindConnectorFrame = binding
          ? resume(binding.token)
          : {
              type: "pair",
              code: (target as Pair).code,
              adapter: adapterInfo.id,
              capabilities: adapterInfo.capabilities,
            };
        let ready = false;
        const current = adapter;
        const socket = exchange(target.url, auth, (frame, send) => {
          if (frame.type === "ready") {
            if (ready) return stop();
            if (!binding) {
              if (!frame.token) return stop();
              binding = {
                url: target.url,
                base: target.base,
                profile: target.profile,
                bindingId: frame.bindingId,
                sessionId: frame.sessionId,
                token: frame.token,
              };
              lock = claim(binding);
              save(binding);
            }
            if (binding.bindingId !== frame.bindingId || binding.sessionId !== frame.sessionId)
              return stop();
            current.attach(send);
            ready = true;
            backoff = 500;
            writeFileSync(marker(binding), String(process.pid), { mode: 0o600 });
            if (process.connected) {
              process.send?.({ ok: true });
              process.disconnect?.();
            }
            return;
          }
          const owner = binding;
          if (ready && frame.type === "toolResult") return current.toolResult(frame);
          if (
            !ready ||
            !owner ||
            frame.type === "toolResult" ||
            frame.sessionId !== owner.sessionId
          )
            return stop();
          current.handle(frame, owner.stored, (id) => {
            if (readBinding()?.token !== owner.token) throw new Error("配对已失效");
            owner.stored = id;
            save(owner);
          });
        });
        stop = socket.stop;
        check = setInterval(() => {
          if (binding && readBinding()?.token !== binding.token) stop();
        }, 1000);
        const code = await socket.closed;
        if (code === 4401) {
          if (binding && readBinding()?.token === binding.token) rmSync(file, { force: true });
          if (!binding) throw new Error("请重新获取配对码");
          return;
        }
        if (!binding) throw new Error("无法连接 Hub，请检查地址和网络");
      } catch (err) {
        if (!binding) throw err;
      } finally {
        clearInterval(check);
        adapter?.detach();
        if (binding) rmSync(marker(binding), { force: true });
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15000);
    }
  } finally {
    adapter?.close();
    lock?.close();
  }
}
