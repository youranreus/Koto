import { fileURLToPath } from "node:url";
import { type MessagePort, parentPort } from "node:worker_threads";
import serialize from "@xterm/addon-serialize";
import headless from "@xterm/headless";
import type { Request, Saved } from "./terminal-history.ts";

const limit = 10 * 1024 * 1024;

class Screen {
  private readonly term: InstanceType<typeof headless.Terminal>;
  private readonly addon = new serialize.SerializeAddon();
  private cwd: string;
  hasDirectoryReports = false;
  directory(path: string) {
    if (this.hasDirectoryReports || this.cwd === path) return;
    this.cwd = path;
  }

  private offset = 0;

  constructor(cols: number, rows: number, cwd: string, previous: Saved | undefined) {
    this.cwd = cwd;
    this.term = new headless.Terminal({
      cols: previous?.cols ?? cols,
      rows: previous?.rows ?? rows,
      allowProposedApi: true,
      scrollback: 50000,
    });
    this.term.loadAddon(this.addon);
    this.term.parser.registerOscHandler(7, (value) => {
      try {
        const url = new URL(value);
        if (url.protocol === "file:") {
          url.hostname = "";
          this.cwd = fileURLToPath(url);
          this.hasDirectoryReports = true;
        }
      } catch {
        /* Unsupported shell directory report. */
      }
      return true;
    });
    if (previous?.data) {
      this.term.write(previous.data + "\x1b[0m\r\n\x1b[2m── 上次终端已结束 ──\x1b[0m\r\n", () =>
        this.term.resize(cols, rows),
      );
    }
  }
  write(chunk: Uint8Array) {
    this.offset += chunk.byteLength;
    this.term.write(chunk);
  }
  resize(cols: number, rows: number) {
    this.term.write("", () => this.term.resize(cols, rows));
  }
  // A write callback runs after all earlier output and before any later writes.
  snapshot(live: boolean): Promise<Saved & { offset: number }> {
    const offset = this.offset;
    return new Promise((resolve, reject) =>
      this.term.write("", () => {
        try {
          let scrollback = Math.min(50000, this.term.buffer.normal.length);
          let data: string;
          for (;;) {
            data = this.addon.serialize({
              scrollback,
              excludeAltBuffer: !live,
              excludeModes: !live,
            });
            if (Buffer.byteLength(data) <= limit) break;
            if (!scrollback) throw Error("terminal_snapshot_too_large");
            scrollback = Math.floor(scrollback / 2);
          }
          resolve({ offset, data, cols: this.term.cols, rows: this.term.rows, cwd: this.cwd });
        } catch (error) {
          reject(error);
        }
      }),
    );
  }

  reset() {
    this.term.write("", () => this.term.reset());
  }
  drain(bytes: number, port: MessagePort) {
    this.term.write("", () => port.postMessage({ bytes, reported: this.hasDirectoryReports }));
  }
  dispose() {
    this.term.dispose();
  }
}
parentPort?.on(
  "message",
  ({
    port,
    cols,
    rows,
    cwd,
    previous,
  }: {
    port: MessagePort;
    cols: number;
    rows: number;
    cwd: string;
    previous?: Saved;
  }) => {
    const screen = new Screen(cols, rows, cwd, previous);
    port.on("message", (msg: Request) => {
      switch (msg.op) {
        case "data":
          screen.write(msg.chunk);
          screen.drain(msg.chunk.byteLength, port);
          break;
        case "reset":
          screen.reset();
          break;
        case "resize":
          screen.resize(msg.cols, msg.rows);
          break;
        case "cwd":
          screen.directory(msg.path);
          break;
        case "snapshot":
          void screen.snapshot(msg.live).then(
            (screen) => port.postMessage({ id: msg.id, screen }),
            () => port.postMessage({ id: msg.id }),
          );
          break;
      }
    });
    port.on("close", () => screen.dispose());
  },
);
