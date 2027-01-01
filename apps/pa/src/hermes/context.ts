import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAsset, isSea } from "node:sea";
import { promisify } from "node:util";
import {
  type MindConnectorFrame,
  type MindHubFrame,
  mindConnectorFrameSchema,
} from "@koto/protocol";

const plugin = (home: string) => join(home, "plugins", "koto-context");
const assets = ["__init__.py", "plugin.yaml"];
const source = (file: string) =>
  isSea()
    ? Buffer.from(getAsset(file))
    : readFileSync(join(import.meta.dirname, "koto-context", file));

// Keep the retry marker until the gateway acknowledges the new files.
export async function syncPlugin(home: string, reload: () => Promise<unknown>, pairing: boolean) {
  const path = plugin(home);
  const pending = join(path, ".reload-pending");
  if (!pairing) {
    if (!existsSync(join(path, ".koto-pa"))) return;
    if (
      !existsSync(pending) &&
      assets.every((file) => {
        const installed = join(path, file);
        return existsSync(installed) && readFileSync(installed).equals(source(file));
      })
    )
      return;
  }
  if (existsSync(path) && !existsSync(join(path, ".koto-pa")))
    throw Error("已有同名的 Hermes 扩展，请先检查 koto-context 目录");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  writeFileSync(join(path, ".koto-pa"), "");
  writeFileSync(pending, "");
  for (const file of assets) {
    const tmp = join(path, randomUUID());
    writeFileSync(tmp, source(file), { flag: "wx" });
    renameSync(tmp, join(path, file));
  }
  if (pairing) await enable(home);
  await reload();
  rmSync(pending, { force: true });
}

async function enable(home: string) {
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
  beforeTool?: () => void,
  skill?: () => { skill: string; args: string } | undefined,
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
      if (raw.length > 96 * 1024 * 1024) return socket.destroy();
      if (!chunk.includes("\n")) return;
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
        if (name === "chatTurn") {
          socket.end(
            JSON.stringify(identity?.kind === "koto" ? { active: true, skill: skill?.() } : {}) +
              "\n",
          );
          return;
        }
        if (name === "beforeTool") {
          if (identity?.kind === "koto") beforeTool?.();
          socket.end("{}\n");
          return;
        }
        const frame = mindConnectorFrameSchema.parse({
          type: "tool",
          source: identity,
          name,
          requestId,
          arguments: args,
        });
        if (
          Buffer.byteLength(raw) > 512 * 1024 &&
          (identity?.kind !== "koto" || !["html_preview", "html_render"].includes(name))
        )
          return socket.destroy();
        raw = "";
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
