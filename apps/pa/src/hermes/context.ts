import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  type MindConnectorFrame,
  type MindHubFrame,
  mindConnectorFrameSchema,
} from "@koto/protocol";

const plugin = (home: string) => join(home, "plugins", "koto-context");
export async function install(home: string) {
  const path = plugin(home);
  if (existsSync(path) && !existsSync(join(path, ".koto-pa")))
    throw Error("已有同名的 Hermes 扩展，请先检查 koto-context 目录");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  writeFileSync(join(path, ".koto-pa"), "");
  for (const file of ["__init__.py", "plugin.yaml"]) {
    const tmp = join(path, randomUUID());
    copyFileSync(join(import.meta.dirname, "koto-context", file), tmp);
    renameSync(tmp, join(path, file));
  }
  try {
    await promisify(execFile)("hermes", ["plugins", "enable", "koto-context"], {
      env: { ...process.env, HERMES_HOME: home },
      timeout: 120000,
    });
  } catch {
    throw Error("无法启用 Koto 扩展，请检查 Hermes 命令和配置。");
  }
}

type Tool = Extract<MindConnectorFrame, { type: "tool" }>;
export function serveContext(
  home: string,
  send: (frame: MindConnectorFrame) => void,
  source: (session: string) => Tool["source"] | undefined,
) {
  const sockets = new Map<string, Socket>();
  const path = join(homedir(), ".koto-pa", `${randomUUID()}.sock`);
  const server = createServer((socket) => {
    let raw = "";
    const requestId = randomUUID();
    socket.setTimeout(35000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(requestId));
    sockets.set(requestId, socket);
    socket.setEncoding("utf8");
    let done = false;
    socket.on("data", (chunk) => {
      if (done) return;
      raw += chunk;
      if (raw.length > 512 * 1024) return socket.destroy();
      if (!raw.includes("\n")) return;
      done = true;
      try {
        const { origin, name, arguments: args } = JSON.parse(raw);
        const identity =
          source(origin.session) ??
          (origin.channel
            ? {
                kind: "trusted",
                channel: origin.channel,
                senderId: origin.sender,
                turnId: origin.turnId,
              }
            : undefined);
        const frame = mindConnectorFrameSchema.parse({
          type: "tool",
          source: identity,
          name,
          requestId,
          arguments: args,
        });
        send(frame);
      } catch {
        socket.destroy();
      }
    });
  });
  let stopped = false;
  server.on("error", () => server.close());
  server.listen(path, () => {
    if (stopped) return;
    try {
      chmodSync(path, 0o600);
      const tmp = join(plugin(home), randomUUID());
      writeFileSync(tmp, path, { mode: 0o600 });
      renameSync(tmp, join(plugin(home), "endpoint"));
    } catch {
      server.close();
    }
  });
  return {
    receive({ requestId, result }: Extract<MindHubFrame, { type: "toolResult" }>) {
      sockets.get(requestId)?.end(`${JSON.stringify(result)}\n`);
    },
    close() {
      stopped = true;
      server.close();
      for (const socket of sockets.values()) socket.destroy();
    },
  };
}
