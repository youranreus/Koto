import { realpathSync, statSync } from "node:fs";
import { BlockList } from "node:net";
import { homedir } from "node:os";
import { resolve as absolute, isAbsolute, join } from "node:path";
import { PrivateJsonFile } from "@koto/client-core";
import { terminalCommands, validBrowser } from "./system-access.ts";
import type { MachineMetricsSample, SystemIntent, SystemResult } from "./system-types.ts";

type Target = {
  targetKey?: string | undefined;
  connected: boolean;
  remote?: boolean | undefined;
  machineId?: string | undefined;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  session?: { cwd: string } | undefined;
  workbench?: { scope: string } | undefined;
  detail: string;
  rows: readonly { text: string }[];
};
export type FileIntent = Extract<SystemIntent, { kind: "file" }>;
export type RevealIntent = Extract<SystemIntent, { kind: "reveal" }>;
export type DirectoryIntent = Extract<SystemIntent, { kind: "directory" }>;
interface SystemIO {
  authorizeFile(intent: FileIntent): Promise<void>;
  target(): Target | undefined;
  browsers(): string[];
  metrics?(): MachineMetricsSample;
  reveal(path: string): void;
  confirm(command: string): boolean;
  runTool(command: string): Promise<void>;
  open(target: string, bundle?: string): Promise<void>;
}
const local = new BlockList();
local.addSubnet("127.0.0.0", 8);
local.addAddress("0.0.0.0");
local.addAddress("::1", "ipv6");
local.addAddress("::", "ipv6");
// The renderer can omit its assistant flag. Only allow a loopback URL that
// also occurs in the active local transcript held by Main, never a prefix.
function localSource(target: Target, url: URL) {
  if (
    target.remote !== false ||
    !target.connected ||
    !target.machineId ||
    !target.sessionId ||
    target.detail !== "ready"
  )
    return false;
  return target.rows.some(({ text }) => {
    for (const [raw] of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      let depth = 0;
      let end = raw.length;
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] === "(") depth++;
        if (raw[i] === ")" && --depth < 0) {
          end = i;
          break;
        }
      }
      if (URL.parse(raw.slice(0, end))?.href === url.href) return true;
    }
    return false;
  });
}
function externalUrl(raw: string, target: Target, source: "assistant" | "transcript" | "terminal") {
  if (!/^https?:\/\/[^/\\]/i.test(raw) || raw.includes("\\")) throw Error();
  const url = new URL(raw);
  if (url.username || url.password) throw Error();
  const host = url.hostname.replace(/\.+$/, "");
  if (
    (!host ||
      /(^|\.)localhost$/.test(host) ||
      local.check(host) ||
      (host.startsWith("[") && local.check(host.slice(1, -1), "ipv6"))) &&
    (source === "assistant" ||
      (source === "terminal" ? target.remote !== false : !localSource(target, url)))
  )
    throw Error();
  return url.href;
}
export class ExternalTools {
  private readonly io: SystemIO;
  private readonly preference: PrivateJsonFile<string>;
  constructor(root: string, io: SystemIO) {
    this.io = io;
    this.preference = new PrivateJsonFile(root, "browser.json", (value) =>
      validBrowser(value) ? value : "",
    );
  }
  private browsers() {
    let browserId = "";
    let browsers: string[] = [];
    try {
      browsers = this.io.browsers().filter(validBrowser);
      browserId = this.preference.load() ?? "";
    } catch {
      /* Unavailable enumeration uses the system browser. */
    }
    return { browsers, browserId: browsers.includes(browserId) ? browserId : "" };
  }
  private async open(target: string, bundle: string, revalidate: () => boolean | Promise<boolean>) {
    if (bundle) {
      try {
        await this.io.open(target, bundle);
        return {};
      } catch {
        if (!(await revalidate())) throw Error();
        await this.io.open(target);
        return { message: "所选应用不可用，已使用系统默认应用。" };
      }
    }
    await this.io.open(target);
    return {};
  }
  async terminalWeb(raw: string, current: () => boolean) {
    const resolve = () => {
      const target = this.io.target();
      if (!target?.connected || !target.sessionId || target.detail !== "ready" || !current())
        throw Error();
      return externalUrl(raw, target, "terminal");
    };
    const url = resolve();
    return this.open(url, this.browsers().browserId, () => resolve() === url);
  }
  private resolveSessionRoot(
    intent: { scope: string; targetKey: string; sessionId: string },
    cwd: string,
  ) {
    const current = this.io.target();
    if (
      current?.remote !== false ||
      !current.connected ||
      current.targetKey !== intent.targetKey ||
      current.sessionId !== intent.sessionId ||
      !intent.scope ||
      current.workbench?.scope !== intent.scope ||
      !current.machineId ||
      !current.projectId ||
      current.detail !== "ready" ||
      current.session?.cwd !== cwd
    )
      throw Error();
    const root = realpathSync(cwd);
    const expected =
      process.platform === "darwin"
        ? absolute(cwd).replace(/^\/(tmp|var|etc)(?=\/|$)/, "/private/$1")
        : absolute(cwd);
    if (root !== expected) throw Error();
    return root;
  }
  private resolveLocalPath(
    intent: { scope: string; targetKey: string; sessionId: string; path: string },
    cwd: string,
  ) {
    const root = this.resolveSessionRoot(intent, cwd);
    const expanded = intent.path.startsWith("~/")
      ? join(homedir(), intent.path.slice(2))
      : intent.path;
    const candidate =
      expanded === "." ? root : isAbsolute(expanded) ? absolute(expanded) : join(root, expanded);
    return realpathSync(candidate);
  }
  private async file(intent: FileIntent) {
    const cwd = this.io.target()?.session?.cwd;
    if (!cwd || !isAbsolute(cwd)) throw Error();
    const resolve = () => this.resolveLocalPath(intent, cwd);
    const path = resolve();
    const file = statSync(path);
    if (!file.isFile()) throw Error();
    const permitted = async () => {
      await this.io.authorizeFile(intent);
      if (resolve() !== path) return false;
      const current = statSync(path);
      return (
        current.dev === file.dev && current.ino === file.ino && current.ctimeMs === file.ctimeMs
      );
    };
    if (!(await permitted())) throw Error();
    if (intent.editor === "finder") {
      this.io.reveal(path);
      return {};
    }
    const bundle = {
      system: "",
      cursor: "com.todesktop.230313mzl4w4u92",
      vscode: "com.microsoft.VSCode",
      zed: "dev.zed.Zed",
      xcode: "com.apple.dt.Xcode",
    }[intent.editor];
    return this.open(path, bundle, permitted);
  }
  private async reveal(intent: RevealIntent) {
    const cwd = this.io.target()?.session?.cwd;
    if (!cwd || !isAbsolute(cwd)) throw Error();
    const path = this.resolveLocalPath(intent, cwd);
    const entry = statSync(path);
    if (!entry.isFile() && !entry.isDirectory()) throw Error();
    this.io.reveal(path);
    return {};
  }
  private async directory(intent: DirectoryIntent) {
    const cwd = this.io.target()?.session?.cwd;
    if (!cwd || !isAbsolute(cwd)) throw Error();
    const resolve = () => this.resolveSessionRoot(intent, cwd);
    const root = resolve();
    const entry = statSync(root);
    if (!entry.isDirectory()) throw Error();
    const valid = () => {
      if (resolve() !== root) return false;
      const current = statSync(root);
      return current.dev === entry.dev && current.ino === entry.ino;
    };
    const bundle = {
      system: "",
      finder: "com.apple.finder",
      cursor: "com.todesktop.230313mzl4w4u92",
      vscode: "com.microsoft.VSCode",
      zed: "dev.zed.Zed",
      xcode: "com.apple.dt.Xcode",
    }[intent.editor];
    return this.open(root, bundle, valid);
  }
  async run(intent: SystemIntent): Promise<SystemResult> {
    try {
      if (intent.kind === "privacy") {
        await this.io.open(
          "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        );
        return {};
      }
      if (intent.kind === "terminal") {
        const commands: Record<string, string> = terminalCommands[intent.harness];
        const command = commands[intent.action];
        if (!command || !this.io.confirm(command)) return {};
        try {
          await this.io.runTool(command);
        } catch {
          return { message: "无法启动编码工具，请检查安装位置后重试。" };
        }
        return {};
      }
      if (intent.kind === "file") return await this.file(intent);
      if (intent.kind === "reveal") return await this.reveal(intent);
      if (intent.kind === "directory") return await this.directory(intent);
      if (intent.kind === "metrics") {
        const metrics = this.io.metrics?.();
        return metrics ? { metrics } : {};
      }
      if (intent.kind === "browsers") return this.browsers();
      if (intent.kind === "browser") {
        if (intent.browserId && !this.browsers().browsers.includes(intent.browserId)) throw Error();
        this.preference.save(intent.browserId);
        return this.browsers();
      }
      if (intent.kind === "web") {
        const resolve = () => {
          const target = this.io.target();
          if (!target || intent.targetKey !== target.targetKey) throw Error();
          return externalUrl(
            intent.url,
            target,
            intent.assistant || intent.browserId !== undefined ? "assistant" : "transcript",
          );
        };
        const url = resolve();
        const choices = this.browsers();
        if (intent.browserId && !choices.browsers.includes(intent.browserId)) throw Error();
        return await this.open(url, intent.browserId ?? choices.browserId, () => resolve() === url);
      }
      throw Error();
    } catch {
      return { message: "无法打开，请检查目标或权限后重试。" };
    }
  }
}
