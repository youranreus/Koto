import { parseKotoUri } from "@koto/client-core";
import type { DesktopCommand, MenuState, SystemEvent } from "./system-types.ts";

export function parseDesktopLink(link: string) {
  if (link.length > 8192) throw Error();
  const route = parseKotoUri(link);
  if (route.kind !== "enroll") return route;
  const hub = new URL(route.hub);
  if (
    route.role !== "client" ||
    hub.protocol !== "https:" ||
    hub.username ||
    hub.password ||
    hub.pathname !== "/" ||
    hub.search ||
    hub.hash ||
    !route.code.trim()
  )
    throw Error();
  return { kind: "enroll", origin: hub.origin } as const;
}

export class SystemRouter {
  private readonly focus: () => void;
  private readonly emit: (event: SystemEvent) => void;
  private readonly pair: (link: string) => Promise<void>;
  private menu: MenuState | undefined;
  private pending: string[] = [];
  constructor(
    focus: () => void,
    emit: (event: SystemEvent) => void,
    pair: (link: string) => Promise<void>,
  ) {
    this.focus = focus;
    this.emit = emit;
    this.pair = pair;
  }
  private blocked = false;
  reset() {
    this.menu = undefined;
    this.blocked = false;
  }
  block(value: boolean) {
    this.blocked = value;
    this.flush();
  }
  enabled(command: DesktopCommand) {
    return (
      !!this.menu &&
      !this.menu.modal &&
      !this.blocked &&
      this.menu.enabled.includes(command) &&
      (this.menu.activeSession || !["info", "files", "terminal", "diff"].includes(command))
    );
  }
  command(command: DesktopCommand) {
    if (this.enabled(command)) this.emit({ kind: "command", command });
  }
  get assistantName() {
    return this.menu?.assistantName || "助理";
  }
  sync(menu: MenuState) {
    this.menu = menu;
    this.flush();
  }
  private flush() {
    if (!this.menu || this.menu.modal || this.blocked) return;
    for (const link of this.pending.splice(0)) this.dispatch(link);
  }
  open(link: string) {
    this.focus();
    if (!this.menu || this.menu.modal || this.blocked) {
      if (this.pending.length >= 8) this.pending.shift();
      this.pending.push(link.length <= 8192 ? link : "");
    } else this.dispatch(link);
  }
  private dispatch(link: string) {
    const invalid = () => this.emit({ kind: "message", message: "无法打开此链接，请检查地址。" });
    try {
      const route = parseDesktopLink(link);
      if (route.kind !== "enroll") return this.emit(route);
      void this.pair(link).catch(() =>
        this.emit({ kind: "message", message: "配对失败，请稍后重试。" }),
      );
    } catch {
      invalid();
    }
  }
}
