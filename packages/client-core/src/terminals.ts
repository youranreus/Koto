import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import {
  type CodingSession,
  ptyCloseResultSchema,
  ptyResizeParamsSchema,
  ptyResizeResultSchema,
  ptySpawnParamsSchema,
  ptySpawnResultSchema,
} from "@koto/protocol";
import {
  DEFAULT_PTY_MAX_CHUNK_BYTES,
  KotoTransportError,
  type PtyStream,
  ptyChannel,
} from "@koto/transport";
import { z } from "zod";
import type { LocalConnection } from "./types.ts";

type Size = { cols: number; rows: number };
export type TerminalItem = Size & {
  id: string;
  status: "connecting" | "live" | "offline" | "unavailable" | "expired";
  pid?: number;
};
export interface TerminalLayout {
  dock: "right" | "bottom";
  activeId?: string;
  collapsed: boolean;
  items: TerminalItem[];
}
const savedEntry = z.strictObject({
  id: z.uuid(),
  instanceId: z.uuid(),
  projectId: z.string().min(1),
  cwd: z.string().min(1),
  pendingSubdirectory: z.literal(true).optional(),
  cols: z.int().positive(),
  rows: z.int().positive(),
});
export const terminalRecoverySchema = z.strictObject({
  scope: z.string(),
  machineId: z.string(),
  panels: z.array(
    z.strictObject({
      sessionId: z.string().min(1),
      dock: z.enum(["bottom", "right"]),
      activeId: z.uuid().optional(),
      collapsed: z.boolean(),
      items: z.array(savedEntry),
    }),
  ),
});
type Recovery = z.infer<typeof terminalRecoverySchema>;
export interface TerminalStorage {
  load(): Recovery | undefined;
  save(record: Recovery): void;
}
type Entry = TerminalItem & z.infer<typeof savedEntry> & { stream?: PtyStream };
type Panel = Omit<TerminalLayout, "items"> & { items: Entry[] };
type DataListener = (sessionId: string, id: string, data: Uint8Array) => void | Promise<void>;
function empty(): Panel {
  return { dock: "bottom", collapsed: true, items: [] };
}

export class Terminals {
  private readonly inputs = new WeakMap<PtyStream, { tail: Promise<void>; bytes: number }>();
  private readonly panels = new Map<string, Panel>();
  private readonly listeners = new Set<(sessionId: string) => void>();
  private readonly data = new Set<DataListener>();
  private connection: LocalConnection | undefined;
  private readonly selected: (id: string) => CodingSession;
  private readonly storage: TerminalStorage | undefined;
  private identity: Pick<Recovery, "scope" | "machineId"> | undefined;
  constructor(selected: (id: string) => CodingSession, storage?: TerminalStorage) {
    this.selected = selected;
    this.storage = storage;
  }
  connect(connection: LocalConnection) {
    this.connection = connection;
    const { terminalScope: scope, machineId } = connection;
    if (!scope || !connection.openPty) return;
    if (this.identity?.scope !== scope || this.identity.machineId !== machineId) {
      this.panels.clear();
      this.identity = { scope, machineId };
      const saved = this.storage?.load();
      if (saved?.scope === scope && saved.machineId === machineId) {
        for (const { sessionId, items, activeId, dock, collapsed } of saved.panels) {
          this.panels.set(sessionId, {
            dock,
            collapsed,
            ...(activeId ? { activeId } : {}),
            items: items.map((item) => ({ ...item, status: "offline" })),
          });
        }
      }
    }
    for (const [sid, panel] of this.panels) {
      for (const entry of panel.items)
        if (entry.status === "offline") void this.attach(connection, sid, entry);
      this.notify(sid);
    }
  }
  private async attach(connection: LocalConnection, sessionId: string, item: Entry) {
    item.status = "connecting";
    try {
      const raw = await connection.request("pty.attach", {
        sessionId,
        instanceId: item.instanceId,
      });
      this.accept(connection, sessionId, item, raw, false);
    } catch (error) {
      if (this.connection !== connection) return;
      item.status =
        error instanceof KotoTransportError && error.code === "not_found"
          ? "expired"
          : error instanceof KotoTransportError && error.retryable
            ? "offline"
            : "unavailable";
      this.notify(sessionId);
    }
  }
  private save() {
    if (!this.identity || !this.storage) return;
    this.storage.save({
      ...this.identity,
      panels: Array.from(this.panels, ([sessionId, panel]) => ({
        sessionId,
        ...panel,
        items: panel.items.map(({ stream, status, pid, ...saved }) => saved),
      })),
    });
  }
  release(sessionId: string) {
    const panel = this.panels.get(sessionId);
    if (!panel) return;
    this.panels.delete(sessionId);
    for (const item of panel.items) item.stream?.close();
    // A settled/deleted session has already been released on Machine.
    try {
      this.save();
    } catch {
      /* stale identities cannot recreate a process */
    }
    this.notify(sessionId);
  }
  disconnect() {
    this.connection = undefined;
    for (const [sid, panel] of this.panels) {
      for (const item of panel.items) {
        item.stream?.close();
        delete item.stream;
        if (item.status !== "expired") item.status = "offline";
      }
      this.notify(sid);
    }
  }
  subscribe(listener: (sessionId: string) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  onData(listener: DataListener) {
    this.data.add(listener);
    return () => {
      this.data.delete(listener);
    };
  }
  private notify(sessionId: string) {
    for (const listener of this.listeners) listener(sessionId);
  }
  list(sessionId: string): TerminalLayout {
    const panel = this.panels.get(sessionId) ?? empty();
    return {
      ...panel,
      items: panel.items.map(
        ({ instanceId, stream, cwd, pendingSubdirectory, projectId, ...item }) => item,
      ),
    };
  }
  private require(sessionId: string, id: string) {
    const item = this.panels.get(sessionId)?.items.find((item) => item.id === id);
    if (!item) throw Error("wrong_terminal");
    return item;
  }
  layout(sessionId: string, patch: Partial<Omit<TerminalLayout, "items">>) {
    const panel = this.panels.get(sessionId) ?? empty();
    if (patch.activeId !== undefined) {
      this.require(sessionId, patch.activeId);
      panel.activeId = patch.activeId;
    }
    if (patch.dock !== undefined) panel.dock = patch.dock;
    if (patch.collapsed !== undefined) panel.collapsed = patch.collapsed;
    this.panels.set(sessionId, panel);
    this.save();
    this.notify(sessionId);
  }
  async open(sessionId: string, options: Size & { runCommand?: string; cwd?: string }) {
    const session = this.selected(sessionId);
    const connection = this.connection;
    if (!connection?.connected || !connection.openPty) throw Error("offline");
    const { cols, rows, runCommand, cwd } = options;
    const item: Entry = {
      projectId: session.projectId,
      cwd: session.cwd,
      ...(cwd === undefined ? {} : { pendingSubdirectory: true as const }),
      id: randomUUID(),
      instanceId: randomUUID(),
      status: "connecting",
      cols,
      rows,
    };
    const params = ptySpawnParamsSchema.parse({
      sessionId,
      projectId: session.projectId,
      instanceId: item.instanceId,
      cols,
      rows,
      ...(cwd === undefined ? {} : { cwd }),
      ...(runCommand === undefined ? {} : { runCommand }),
    });
    const panel = this.panels.get(sessionId) ?? empty();
    panel.items.push(item);
    this.panels.set(sessionId, panel);
    try {
      this.layout(sessionId, { activeId: item.id, collapsed: false });
      const raw = await connection.request("pty.spawn", params, randomUUID());
      this.accept(connection, sessionId, item, raw, runCommand !== undefined);
      return item.id;
    } catch (error) {
      if (this.connection === connection) {
        if (error instanceof KotoTransportError && error.retryable) {
          item.status = "offline";
          this.notify(sessionId);
        } else this.remove(sessionId, item);
      }
      throw error;
    }
  }
  private accept(
    connection: LocalConnection,
    sessionId: string,
    item: Entry,
    raw: unknown,
    run: boolean,
  ) {
    const result = ptySpawnResultSchema.parse(raw);
    if (
      result.channel !== ptyChannel(result.ptyId) ||
      result.sessionId !== sessionId ||
      result.projectId !== item.projectId ||
      (result.cwd !== item.cwd &&
        (!item.pendingSubdirectory ||
          posix.normalize(result.cwd) !== result.cwd ||
          !result.cwd.startsWith(posix.join(item.cwd, "/")))) ||
      (run && !result.runStarted)
    )
      throw Error("wrong_terminal");
    if (
      this.connection !== connection ||
      !connection.connected ||
      !connection.openPty ||
      !this.panels.get(sessionId)?.items.includes(item)
    )
      throw Error("offline");
    // Machine resolves symlinks. Bind every future attachment to the exact
    // canonical directory, even if the original link is later retargeted.
    if (item.pendingSubdirectory) {
      item.cwd = result.cwd;
      delete item.pendingSubdirectory;
      this.save();
    }
    const stream = connection.openPty(result.ptyId);
    Object.assign(item, {
      stream,
      pid: result.pid,
      status: "live",
      cols: result.cols,
      rows: result.rows,
    });
    this.bind(sessionId, item, stream);
    this.notify(sessionId);
  }
  private bind(sessionId: string, item: Entry, stream: PtyStream) {
    const consume = async (frame: Uint8Array) => {
      if (item.stream !== stream || !this.connection?.connected) return;
      await Promise.allSettled(
        Array.from(this.data, async (listener) => listener(sessionId, item.id, frame)),
      );
    };
    stream.onData(consume, { bytes: 32768, delayMs: 12 });
    stream.onClose(({ remaining }) => {
      if (item.stream !== stream) return;
      if (remaining) void consume(remaining);
      delete item.stream;
      item.status = this.connection?.connected ? "expired" : "offline";
      this.notify(sessionId);
    });
  }
  private live(sessionId: string, id: string) {
    this.selected(sessionId);
    const item = this.require(sessionId, id);
    const stream = item.stream;
    const connection = this.connection;
    if (!connection?.connected || stream?.state !== "open") throw Error("offline");
    return { connection, item, stream };
  }
  async input(sessionId: string, id: string, data: Uint8Array) {
    // Encode once upstream. Serialize whole pastes per live stream so later
    // keystrokes cannot interleave, or follow a reconnect onto a new stream.
    const { stream } = this.live(sessionId, id);
    const queue = this.inputs.get(stream) ?? { tail: Promise.resolve(), bytes: 0 };
    if (queue.bytes + data.byteLength > 2 * 1024 * 1024) throw Error("input_busy");
    queue.bytes += data.byteLength;
    const write = queue.tail.then(async () => {
      for (let offset = 0; offset < data.byteLength; offset += DEFAULT_PTY_MAX_CHUNK_BYTES) {
        await stream.send(data.subarray(offset, offset + DEFAULT_PTY_MAX_CHUNK_BYTES));
      }
    });
    queue.tail = write;
    this.inputs.set(stream, queue);
    try {
      await write;
    } finally {
      queue.bytes -= data.byteLength;
      if (queue.tail === write) this.inputs.delete(stream);
    }
  }
  async resize(sessionId: string, id: string, cols: number, rows: number) {
    const { connection, item, stream } = this.live(sessionId, id);
    const response = ptyResizeResultSchema.parse(
      await connection.request(
        "pty.resize",
        ptyResizeParamsSchema.parse({ ptyId: stream.ptyId, cols, rows }),
        randomUUID(),
      ),
    );
    if (item.stream !== stream || response.ptyId !== stream.ptyId) throw Error("wrong_terminal");
    item.cols = response.cols;
    item.rows = response.rows;
    this.notify(sessionId);
  }
  private remove(sessionId: string, item: Entry) {
    const panel = this.panels.get(sessionId);
    if (!panel) return;
    panel.items = panel.items.filter((i) => i !== item);
    if (item.id === panel.activeId) {
      const next = panel.items.at(-1);
      if (next) panel.activeId = next.id;
      else {
        delete panel.activeId;
        panel.collapsed = true;
      }
    }
    item.stream?.close();
    this.save();
    this.notify(sessionId);
  }
  async close(sessionId: string, id: string) {
    const item = this.require(sessionId, id);
    if (item.status !== "expired") {
      const { stream, connection } = this.live(sessionId, id);
      const response = ptyCloseResultSchema.parse(
        await connection.request("pty.close", { ptyId: stream.ptyId }, randomUUID()),
      );
      if (response.ptyId !== stream.ptyId || connection !== this.connection)
        throw Error("wrong_terminal");
    }
    this.remove(sessionId, item);
  }
}
