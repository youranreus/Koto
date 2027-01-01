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
import { syncPlugin } from "./hermes/context.ts";

const dir = join(homedir(), ".koto-pa");
const file = join(dir, "connection.json");
const pendingFile = join(dir, "pending.json");
type Target = { url: string; base: string; profile: string };
type Pair = Target & { code: string };
type Binding = Target & { token: string; bindingId: string; sessionId: string; stored?: string };

function read(path: string): Binding | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}
export function confirmedBinding() {
  return read(file);
}
export function readBinding() {
  return read(pendingFile) ?? confirmedBinding();
}
// Serialize promotion with writes and cleanup by the outgoing worker.
function changeCredentials(change: () => void) {
  const lock = new DatabaseSync(join(dir, "credentials.db"));
  try {
    lock.exec("PRAGMA busy_timeout=2000; BEGIN EXCLUSIVE");
    change();
  } finally {
    lock.close();
  }
}
function save(binding: Binding, path: string) {
  const tmp = `${path}.${randomUUID()}`;
  try {
    writeFileSync(tmp, JSON.stringify(binding), { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
function forget(binding: Binding) {
  changeCredentials(() => {
    for (const path of [file, pendingFile])
      if (read(path)?.token === binding.token) rmSync(path, { force: true });
  });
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
  const ws = new WebSocket(url, {
    headers: { "X-Koto-Scratch-Media": "1" },
    handshakeTimeout: 10000,
    maxPayload: 72 * 1024 * 1024,
  });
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
  const send = (frame: MindConnectorFrame) => {
    const text = JSON.stringify(frame);
    const size = 512 * 1024;
    if (
      frame.type !== "tool" ||
      frame.source.kind !== "koto" ||
      !["html_preview", "html_render"].includes(frame.name) ||
      Buffer.byteLength(text) <= size
    )
      return ws.send(text);
    // Only a private HTML tool call may span frames. The first byte is 1 for the final chunk.
    const data = Buffer.from(text);
    for (let offset = 0; offset < data.length; offset += size) {
      const next = offset + size;
      ws.send(
        Buffer.concat([Buffer.from([Number(next >= data.length)]), data.subarray(offset, next)]),
      );
    }
  };
  ws.on("open", () => send(auth));
  let failure: unknown;
  ws.on("message", (data) => {
    try {
      const frame = mindHubFrameSchema.parse(JSON.parse(data.toString()));
      if (frame.type === "ready") clearTimeout(timer);
      onFrame(frame, send);
    } catch (error) {
      failure = error;
      ws.terminate();
    }
  });
  ws.on("close", (code) => {
    clearTimeout(timer);
    clearInterval(heartbeat);
    if (failure) closed.reject(failure);
    else closed.resolve(code);
  });
  return { closed: closed.promise, stop: () => ws.terminate() };
}

const resume = (token: string): MindConnectorFrame => ({
  type: "resume",
  token,
  capabilities: adapterInfo.capabilities,
});
export async function disconnect(binding: Binding): Promise<void> {
  const previous = read(pendingFile)?.token === binding.token ? read(file) : undefined;
  const socket = exchange(binding.url, resume(binding.token), (frame, send) => {
    if (frame.type === "ready") send({ type: "disconnect" });
  });
  const timer = setTimeout(socket.stop, 15000);
  const code = await socket.closed.finally(() => clearTimeout(timer));
  if (code !== 1000 && code !== 4401) throw new Error("解除配对失败，请检查 Hub 连接后重试");
  forget(binding);
  if (previous && code === 4401) await disconnect(previous);
  else if (previous && code === 1000) forget(previous);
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
export async function serve(target: Pair | Binding, onReady?: () => void): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let binding = "token" in target ? target : undefined;
  let pending = !!binding && read(pendingFile)?.token === binding.token;
  const ownsCredentials = (owner: Binding) =>
    read(pending ? pendingFile : file)?.token === owner.token;
  let lock = binding ? claim(binding) : undefined;
  let stop = () => {};
  let adapter: Awaited<ReturnType<typeof openHermes>> | undefined;
  try {
    let backoff = 500;
    let pluginChecked = false;
    while (!binding || ownsCredentials(binding)) {
      let check: NodeJS.Timeout | undefined;
      try {
        if (!adapter) {
          const candidate = await discover(adapterInfo.id, target.profile, target.base);
          if (!pluginChecked) {
            await syncPlugin(
              candidate.home,
              () => candidate.control.reloadPlugins(candidate.home),
              !binding,
            );
            pluginChecked = true;
          }
          adapter = await openHermes(candidate, () => {
            adapter = undefined;
            stop();
          });
        }
        const auth: MindConnectorFrame = binding
          ? resume(binding.token)
          : {
              type: "prepare",
              code: (target as Pair).code,
              adapter: adapterInfo.id,
              capabilities: adapterInfo.capabilities,
            };
        let ready = false;
        const current = adapter;
        const socket = exchange(target.url, auth, (frame, send) => {
          if (frame.type === "prepared") {
            if (binding) return stop();
            const candidate: Binding = {
              url: target.url,
              base: target.base,
              profile: target.profile,
              bindingId: frame.bindingId,
              sessionId: frame.sessionId,
              token: frame.token,
            };
            lock = claim(candidate);
            changeCredentials(() => {
              if (existsSync(pendingFile)) throw new Error("请先执行 koto-pa serve 恢复上次配对");
              save(candidate, pendingFile);
            });
            pending = true;
            binding = candidate;
            send({ type: "confirm", token: candidate.token });
            return;
          }
          if (frame.type === "ready") {
            if (
              ready ||
              !binding ||
              binding.bindingId !== frame.bindingId ||
              binding.sessionId !== frame.sessionId
            )
              return stop();
            if (pending) {
              const owner = binding;
              changeCredentials(() => {
                if (!ownsCredentials(owner)) throw new Error("配对已失效");
                renameSync(pendingFile, file);
              });
              pending = false;
            }
            current.attach(send);
            ready = true;
            backoff = 500;
            writeFileSync(marker(binding), String(process.pid), { mode: 0o600 });
            onReady?.();
            onReady = undefined;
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
            changeCredentials(() => {
              if (!ownsCredentials(owner)) throw new Error("配对已失效");
              owner.stored = id;
              save(owner, file);
            });
          });
        });
        stop = socket.stop;
        check = setInterval(() => {
          if (binding && !ownsCredentials(binding)) stop();
        }, 1000);
        const code = await socket.closed;
        if (code === 4401) {
          if (binding) forget(binding);
          if (pending && "token" in target) {
            const previous = read(file);
            if (previous) return serve(previous);
          }
          if (!binding || pending) {
            binding = undefined;
            throw new Error("请重新获取配对码");
          }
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
