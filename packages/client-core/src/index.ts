import { randomUUID } from "node:crypto";
import {
  type Project,
  projectListResultSchema,
  projectRegisterResultSchema,
  sessionCreateResultSchema,
} from "@koto/protocol";
import { KotoTransportError } from "@koto/transport";
import {
  type LocalCreate,
  type LocalRecord,
  type LocalStorage,
  localCreateSchema,
  localRecordSchema,
} from "./record.ts";
import { SessionFeed } from "./session.ts";
import type { LocalConnection } from "./types.ts";

export { connectLoopback } from "./loopback.ts";
export type { LocalCreate, LocalRecord, LocalStorage, PendingCreate } from "./record.ts";
export type { LocalConnection } from "./types.ts";

export interface LocalClientOptions {
  storage: LocalStorage;
  now?: () => number;
  newId?: () => string;
}
export class LocalClient {
  private readonly storage: LocalStorage;
  private readonly now: () => number;
  private readonly listeners = new Set<(snapshot: LocalSnapshot) => void>();
  private detail: "idle" | "loading" | "ready" | "failed" = "idle";
  private feed: SessionFeed | undefined;
  private unsubscribe: (() => void) | undefined;
  private generation = 0;
  private registering = false;
  private readonly newId: () => string;
  private connection: LocalConnection | undefined;
  private ready = false;
  private projects: Project[] = [];
  private record: LocalRecord | undefined;
  private stopClose: (() => void) | undefined;
  constructor(options: LocalClientOptions) {
    this.storage = options.storage;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    const record = this.storage.load();
    this.record = record === undefined ? undefined : localRecordSchema.parse(record);
  }
  subscribe(listener: (snapshot: LocalSnapshot) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private publish() {
    for (const listener of this.listeners) listener(this.snapshot());
  }
  private save(record: LocalRecord) {
    const checked = localRecordSchema.parse(record);
    this.storage.save(checked);
    this.record = checked;
    this.publish();
  }
  snapshot() {
    return structuredClone({
      machineId: this.connection?.machineId ?? this.record?.project.machineId,
      connected: this.ready && this.connection?.connected === true,
      projects: this.projects,
      project: this.record?.project,
      session: this.feed?.session ?? this.record?.session,
      pending: this.record?.pending,
      events: this.feed?.events ?? [],
      draft: this.feed?.draft,
      detail: this.detail,
    });
  }
  async connect(connection: LocalConnection) {
    this.disconnect();
    this.connection = connection;
    this.stopClose = connection.onClose(() => {
      if (this.connection === connection) this.disconnect();
    });
    try {
      if (
        !connection.connected ||
        !connection.machineId ||
        !connection.epochId ||
        (this.record &&
          (this.record.project.machineId !== connection.machineId ||
            this.record.epochId !== connection.epochId))
      )
        throw new Error("local_identity_mismatch");
      const result = projectListResultSchema.parse(await connection.request("project.list", {}));
      if (
        this.connection !== connection ||
        !connection.connected ||
        result.epochId !== connection.epochId ||
        result.projects.some((p) => p.machineId !== connection.machineId)
      )
        throw new Error("local_directory_mismatch");
      this.projects = result.projects;
      this.ready = true;
      this.publish();
      if (this.record?.session) await this.refreshSession();
    } catch (error) {
      if (this.connection === connection) this.disconnect();
      throw error;
    }
  }
  disconnect() {
    const previous = this.connection;
    this.connection = undefined;
    this.ready = false;
    this.endSubscription();
    this.stopClose?.();
    this.stopClose = undefined;
    previous?.close();
    if (previous) this.publish();
  }
  private online() {
    if (!this.ready || !this.connection?.connected) throw new Error("offline");
    return this.connection;
  }
  async registerProject(rootPath: string) {
    const connection = this.online();
    if (this.registering || this.record?.pending || !rootPath.startsWith("/"))
      throw new Error("cannot_register");
    this.registering = true;
    try {
      const result = projectRegisterResultSchema.parse(
        await connection.request("project.register", { rootPath }, this.newId()),
      );
      if (
        this.online() !== connection ||
        result.epochId !== connection.epochId ||
        result.project.machineId !== connection.machineId
      )
        throw new Error("wrong_project");
      this.projects = [
        ...this.projects.filter((p) => p.projectId !== result.project.projectId),
        result.project,
      ];
      this.clearFeed();
      this.save({ version: 1, epochId: connection.epochId, project: result.project });
      return result.project;
    } finally {
      this.registering = false;
    }
  }
  selectProject(projectId: string) {
    const connection = this.online();
    const project = this.projects.find((p) => p.projectId === projectId);
    if (!project || this.record?.pending || this.registering) throw new Error("cannot_select");
    this.clearFeed();
    this.save({ version: 1, epochId: connection.epochId, project });
  }
  async createSession(input: LocalCreate) {
    const connection = this.online();
    const record = this.record;
    if (
      !record ||
      record.pending ||
      record.session ||
      this.registering ||
      !this.projects.some(
        (p) => p.projectId === record.project.projectId && p.rootPath === record.project.rootPath,
      )
    )
      throw new Error("cannot_create");
    const pending = {
      clientActionId: this.newId(),
      createdAt: new Date(this.now()).toISOString(),
      input: localCreateSchema.parse(input),
    };
    this.save({ ...record, pending });
    if (this.online() !== connection) throw new Error("disconnected");
    let response: ReturnType<typeof sessionCreateResultSchema.parse>;
    try {
      response = sessionCreateResultSchema.parse(
        await connection.request(
          "session.create",
          { ...pending.input, projectId: record.project.projectId },
          pending.clientActionId,
        ),
      );
    } catch (error) {
      // A transport failure does not imply rejection. Keep the original operation for reconciliation.
      if (
        this.connection === connection &&
        connection.connected &&
        error instanceof KotoTransportError &&
        !error.details?.sessionId &&
        ["forbidden", "unauthorized", "invalid_request", "not_found"].includes(error.code)
      )
        this.save(record);
      throw error;
    }
    const session = response.session;
    if (
      this.online() !== connection ||
      response.epochId !== connection.epochId ||
      session.machineId !== connection.machineId ||
      session.projectId !== record.project.projectId ||
      response.turn?.sessionId !== session.sessionId ||
      (pending.input.harnessId && pending.input.harnessId !== session.harnessId) ||
      (pending.input.worktreeId && session.worktreeId !== pending.input.worktreeId) ||
      (pending.input.createWorktree && !session.worktreeId) ||
      (!pending.input.worktreeId &&
        !pending.input.createWorktree &&
        session.cwd !== record.project.rootPath)
    )
      throw new Error("wrong_session");
    this.save({ ...record, session });
    await this.refreshSession();
    return session;
  }
  private endSubscription() {
    this.generation++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
  private clearFeed() {
    this.endSubscription();
    this.feed = undefined;
    this.detail = "idle";
  }
  async refreshSession() {
    const connection = this.online();
    const session = this.record?.session;
    if (!session) throw new Error("missing_session");
    this.endSubscription();
    const generation = this.generation;
    let received = false;
    const current = () =>
      this.generation === generation && this.connection === connection && connection.connected;
    const failed = () => {
      if (!current()) return;
      this.endSubscription();
      this.detail = "failed";
      this.publish();
    };
    this.detail = "loading";
    this.publish();
    try {
      const stop = await connection.subscribe(
        session.sessionId,
        (frame) => {
          if (!current()) return;
          try {
            if (this.feed?.receive(frame)) this.publish();
          } catch {
            failed();
          }
        },
        (snapshot) => {
          if (!current()) return;
          this.feed = new SessionFeed(session, connection.epochId, snapshot);
          received = true;
          this.detail = "ready";
          this.publish();
        },
      );
      if (current() && received) this.unsubscribe = stop;
      else {
        stop();
        failed();
      }
    } catch {
      failed();
    }
  }
}
export type LocalSnapshot = ReturnType<LocalClient["snapshot"]>;
export { daemonDiscoveryInfoSchema, harnessCatalogGetResultSchema } from "@koto/protocol";
export { FileLocalStorage } from "./storage.ts";
