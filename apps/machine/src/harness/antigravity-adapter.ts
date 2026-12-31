import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  HarnessAccountInfo,
  HarnessCapabilities,
  InteractionMode,
  RuntimeMode,
  SubscriptionWindow,
} from "@koto/protocol";
import { AcpHarnessAdapter, type AcpHarnessAdapterOptions } from "./acp-adapter.ts";
import type { AcpJsonRpcClient } from "./acp-jsonrpc.ts";
import type {
  HarnessCompactInput,
  HarnessPermissionDecision,
  HarnessPermissionRequest,
  HarnessPromptCallbacks,
  HarnessPromptInput,
} from "./adapter.ts";
import { AntigravitySubagentTracker } from "./antigravity-subagents.ts";
import { asRecord } from "./shared.ts";
import { resetTime } from "./subscription-usage.ts";
import { runTitleCommand } from "./title-command.ts";

export class AntigravityHarnessAdapter extends AcpHarnessAdapter {
  private readonly settingsFile: string | undefined;
  private readonly subagentTrackers = new Map<string, AntigravitySubagentTracker>();
  private readonly brainRoots: readonly string[] | undefined;
  async generateTitle(
    prompt: string,
    model: string | undefined,
    controller: AbortController,
  ): Promise<string> {
    if (this.args[0] !== "acp") return "";
    const stdout = await runTitleCommand(
      this.command,
      [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--sandbox",
        "--effort",
        "low",
        "--print-timeout",
        "45s",
        ...(model ? ["--model", model] : []),
      ],
      this.buildSpawnEnv(),
      `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
      controller.signal,
    );
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const record = asRecord(parsed);
      if (record?.event !== "result") continue;
      const result = asRecord(record.result);
      if (result?.status !== "SUCCESS") return "";
      if (result.structured_output !== undefined) {
        return JSON.stringify(result.structured_output);
      }
      return typeof result.response === "string" ? result.response : "";
    }
    return "";
  }

  async readSubscriptionUsage(): Promise<SubscriptionWindow[] | null> {
    const args = this.args[0] === "acp" ? [] : this.args;
    const { stdout } = await promisify(execFile)(this.command, [...args, "usage", "--json"], {
      env: this.buildSpawnEnv(),
      cwd: tmpdir(),
      timeout: 13500,
    });
    const result = JSON.parse(stdout);
    if (result.status !== "SUCCESS" || result.command?.name !== "usage") throw Error();
    const windows: SubscriptionWindow[] = [];
    for (const group of result.command.data.groups) {
      for (const bucket of group.buckets ?? []) {
        const fraction = bucket.remaining_fraction;
        if (typeof fraction !== "number" || fraction < 0 || fraction > 1) continue;
        const name = group.name?.replace(/ models$/i, "");
        const thirdParty = bucket.id.startsWith("3p-") || /^Claude and GPT$/i.test(name);
        windows.push({
          id: bucket.id,
          group: thirdParty ? "Claude 和 GPT" : name || "Gemini",
          modelFamilies: thirdParty ? ["claude", "gpt"] : ["gemini"],
          usedPercent: Math.round((1 - fraction) * 10000) / 100,
          ...(bucket.window === "weekly"
            ? { windowDurationMins: 10080 }
            : bucket.window === "5h"
              ? { windowDurationMins: 300 }
              : {}),
          ...resetTime(bucket.reset_time),
        });
      }
    }
    return windows;
  }

  constructor(
    options: AcpHarnessAdapterOptions & {
      settingsDirectory?: string;
      brainRoots?: readonly string[];
    } = {},
  ) {
    super({ ...options, harnessId: "antigravity" });
    this.settingsFile = options.settingsDirectory
      ? join(options.settingsDirectory, "antigravity.json")
      : undefined;
    this.brainRoots = options.brainRoots;
  }

  private getOrCreateSubagentTracker(
    sessionId: string,
    harnessSessionId: string,
  ): AntigravitySubagentTracker {
    let tracker = this.subagentTrackers.get(sessionId);
    if (!tracker) {
      tracker = new AntigravitySubagentTracker({
        sessionId,
        harnessSessionId,
        env: this.buildSpawnEnv(),
        ...(this.brainRoots ? { brainRoots: this.brainRoots } : {}),
      });
      this.subagentTrackers.set(sessionId, tracker);
    }
    return tracker;
  }

  protected override onPromptStarted(
    sessionId: string,
    harnessSessionId: string,
    callbacks: HarnessPromptCallbacks,
  ): void {
    this.getOrCreateSubagentTracker(sessionId, harnessSessionId).onTurnStart(callbacks);
  }

  protected override onPromptEnded(sessionId: string, _harnessSessionId: string): void {
    this.subagentTrackers.get(sessionId)?.onTurnEnd();
  }

  protected override onSessionUnloaded(sessionId: string): void {
    const tracker = this.subagentTrackers.get(sessionId);
    if (tracker) {
      tracker.dispose();
      this.subagentTrackers.delete(sessionId);
    }
  }

  protected override interceptSessionUpdate(
    sessionId: string,
    harnessSessionId: string,
    _root: Record<string, unknown>,
    update: Record<string, unknown>,
    callbacks: HarnessPromptCallbacks | null,
  ): boolean {
    return this.getOrCreateSubagentTracker(sessionId, harnessSessionId).interceptUpdate(
      update,
      callbacks,
    );
  }

  protected override readCapabilities(caps: HarnessCapabilities, init: unknown, session?: unknown) {
    if (init) {
      const agent = asRecord(asRecord(init)?.agentCapabilities);
      const ext = asRecord(asRecord(agent?._meta)?.antigravity);
      caps.systemPromptAppend = asRecord(ext?.systemPrompt)?.append === true;
    }
    if (session === undefined) return;
    const result = asRecord(session);
    const config = result?.configOptions;
    const modeConfig = Array.isArray(config)
      ? asRecord(config.find((item) => asRecord(item)?.id === "mode"))
      : null;
    const modes = asRecord(result?.modes)?.availableModes ?? modeConfig?.options;
    // A completed negotiation without modes cannot guarantee per-turn permission changes.
    caps.availableModes = [];
    if (Array.isArray(modes))
      caps.availableModes = modes.flatMap((item) => {
        const id = asRecord(item)?.id ?? asRecord(item)?.value;
        return typeof id === "string" && id.length > 0 ? [id] : [];
      });
  }

  protected override readProbeAccount(
    _init: unknown,
    session: unknown,
  ): HarnessAccountInfo | undefined {
    const agyMeta = asRecord(asRecord(asRecord(session)?._meta)?.antigravity);
    if (!agyMeta) return undefined;
    const tier = asRecord(agyMeta.tier);
    const plan =
      typeof tier?.name === "string" && tier.name.trim().length > 0
        ? tier.name.trim()
        : typeof tier?.id === "string" && tier.id.trim().length > 0
          ? tier.id.trim()
          : undefined;
    const acct = asRecord(agyMeta.account);
    const email =
      typeof acct?.email === "string" && acct.email.trim().length > 0
        ? acct.email.trim()
        : undefined;
    if (plan === undefined && email === undefined) {
      return undefined;
    }
    return {
      ...(email !== undefined ? { email } : {}),
      ...(plan !== undefined ? { plan } : {}),
      authType: "oauth-personal",
    };
  }

  private readonly commandWaiters = new WeakMap<HarnessCapabilities, () => void>();

  protected override async awaitCommands(caps: HarnessCapabilities) {
    if (caps.slashCommands || !caps.availableModes?.length) return;
    // agy sends available_commands_update just after session/new returns.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.commandWaiters.delete(caps);
        resolve();
      };
      const timer = setTimeout(done, 400);
      this.commandWaiters.set(caps, done);
    });
  }

  protected override readCommands(caps: HarnessCapabilities, params: unknown) {
    const update = asRecord(asRecord(params)?.update);
    if (
      update?.sessionUpdate !== "available_commands_update" ||
      !Array.isArray(update.availableCommands)
    )
      return;
    caps.slashCommands = [
      ...new Set(
        update.availableCommands.flatMap((item) => {
          const name = asRecord(item)?.name;
          return typeof name === "string" && /^[\p{L}\p{N}_.:-]{1,128}$/u.test(name) ? [name] : [];
        }),
      ),
    ].slice(0, 512);
    caps.compactContext = caps.slashCommands.includes("compact");
    this.commandWaiters.get(caps)?.();
  }

  compactContext(input: HarnessCompactInput, callbacks: HarnessPromptCallbacks) {
    return this.prompt({ ...input, prompt: "/compact" }, callbacks);
  }

  protected override sessionExtras(caps: HarnessCapabilities, stable?: string) {
    const settings =
      this.settingsFile && existsSync(this.settingsFile)
        ? asRecord(JSON.parse(readFileSync(this.settingsFile, "utf8")))
        : asRecord({});
    if (!settings) throw new Error("Antigravity 配置格式不正确");
    const userPrompt = settings.systemPrompt;
    if (userPrompt !== undefined && typeof userPrompt !== "string")
      throw new Error("系统指令必须是文本");
    if (userPrompt && !caps.systemPromptAppend)
      throw new Error("当前版本的 Antigravity 不支持追加系统指令，请升级后重试");
    const append = [userPrompt, stable].filter(Boolean).join("\n\n");
    const servers = settings.mcpServers ?? [];
    if (!Array.isArray(servers)) throw new Error("MCP 服务列表格式不正确");
    const mcpServers = servers.map((value) => {
      const server = asRecord(value);
      const args = server?.args ?? [];
      if (
        typeof server?.name !== "string" ||
        !server.name.trim() ||
        typeof server.command !== "string" ||
        !server.command.trim() ||
        !Array.isArray(args) ||
        !args.every((arg) => typeof arg === "string")
      )
        throw new Error("请检查 MCP 服务名称、启动命令和参数");
      return { name: server.name, command: server.command, args, env: [] };
    });
    return { mcpServers, meta: append ? { antigravity: { systemPrompt: { append } } } : {} };
  }

  private nativeMode(runtime: RuntimeMode, interaction: InteractionMode) {
    if (interaction === "plan") return "plan";
    if (runtime === "auto-accept-edits") return "accept-edits";
    return runtime === "auto" ? "auto" : "default";
  }

  supportsStrategy(caps: HarnessCapabilities, runtime: RuntimeMode, interaction: InteractionMode) {
    return (
      !caps.availableModes ||
      (caps.availableModes.includes(this.nativeMode(runtime, "default")) &&
        caps.availableModes.includes(this.nativeMode(runtime, interaction)))
    );
  }

  protected override async prepareTurn(
    client: AcpJsonRpcClient,
    input: HarnessPromptInput,
    caps: HarnessCapabilities,
  ) {
    // Explicitly reset the native mode after resume and after a more permissive turn.
    const modeId = this.nativeMode(input.runtimeMode, input.interactionMode);
    if (!this.supportsStrategy(caps, input.runtimeMode, input.interactionMode))
      throw new Error("当前版本的 Antigravity 不支持所选模式，请更换模式或升级后重试");
    await client.request("session/set_mode", { sessionId: input.harnessSessionId, modeId }, 30000);
  }

  protected override permissionForTurn(
    input: HarnessPromptInput,
    request: HarnessPermissionRequest,
  ): HarnessPermissionDecision | undefined {
    if (request.harnessSessionId !== input.harnessSessionId) return { outcome: "cancelled" };
    if (input.interactionMode === "plan") {
      // Never let saved approval rules authorize a side effect while planning.
      if (!["read", "search", "think"].includes(request.toolCall?.kind ?? ""))
        return { outcome: "cancelled" };
    }
    if (input.runtimeMode !== "full-access") return undefined;
    const allow =
      request.options.find((option) => option.kind === "allow_once") ??
      request.options.find(
        (option) => option.kind === "allow_session" || option.kind === "allow_for_session",
      ) ??
      request.options.find((option) => option.kind === "allow_always");
    return allow
      ? {
          outcome: "selected",
          optionId: allow.optionId,
          decision: allow.decision ?? "accept",
        }
      : undefined;
  }
}
