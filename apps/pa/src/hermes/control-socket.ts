import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { isAbsolute, join } from "node:path";
import { createKotoError, isLoopbackHostname, KotoTransportError } from "@koto/transport";

export const HERMES_CONTROL_PROTOCOL = 1 as const;
export const HERMES_WS_PROTOCOL = "hermes-gateway-v1" as const;
export const HERMES_TICKET_PROTOCOL_PREFIX = "hermes-gateway-ticket." as const;

export type HermesTicketPurpose = "interactive" | "native-http";

export interface HermesIdentifyResult {
  readonly pid: number;
  readonly instanceId: string;
  readonly profile: string;
  readonly hermesHome: string;
  readonly apiOrigin: string;
  readonly state: string;
  readonly authorityEpoch: number;
  readonly runtimeProtocol: number;
  readonly servedProfiles: ReadonlyArray<{ readonly profileId: string; readonly home: string }>;
  readonly capabilities: readonly string[];
  readonly codeVersion?: string;
}

export interface HermesResolvedEndpoint {
  readonly profileId: string;
  readonly instanceId: string;
  readonly authorityEpoch: number;
  readonly runtimeProtocol: number;
  readonly apiOrigin: string;
  readonly wsUrl: string;
  readonly wsProtocol: string;
  readonly ticketProtocolPrefix: string;
  readonly capabilities: readonly string[];
}

export interface HermesSessionTicket {
  readonly ticket: string;
  readonly expiresInSeconds: number;
  readonly instanceId: string;
  readonly profileId: string;
  readonly runtimeProtocol: number;
  readonly purpose: HermesTicketPurpose;
}

export interface HermesControlSocketOptions {
  readonly hermesHome: string;
  readonly socketPath?: string;
  readonly timeoutMs?: number;
}

function assertLoopbackHttpOrigin(origin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new KotoTransportError(
      createKotoError("protocol_error", `Invalid Hermes api_origin "${origin}"`, false),
    );
  }
  if (parsed.protocol !== "http:" || !isLoopbackHostname(parsed.hostname)) {
    throw new KotoTransportError(
      createKotoError(
        "forbidden",
        `Hermes api_origin must be loopback http://127.0.0.1:<port>, got "${origin}"`,
        false,
        { apiOrigin: origin },
      ),
    );
  }
  return origin;
}

function assertLoopbackWsUrl(wsUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(wsUrl);
  } catch {
    throw new KotoTransportError(
      createKotoError("protocol_error", `Invalid Hermes ws_url "${wsUrl}"`, false),
    );
  }
  if (parsed.protocol !== "ws:" || !isLoopbackHostname(parsed.hostname)) {
    throw new KotoTransportError(
      createKotoError(
        "forbidden",
        `Hermes ws_url must be loopback ws://127.0.0.1:<port>/api/ws, got "${wsUrl}"`,
        false,
        { wsUrl },
      ),
    );
  }
  return wsUrl;
}

export function resolveHermesControlSocketPath(
  hermesHome: string,
  configuredPath?: string,
): string {
  if (configuredPath !== undefined && configuredPath.length > 0 && existsSync(configuredPath)) {
    return configuredPath;
  }
  const direct = join(hermesHome, "gateway.sock");
  if (existsSync(direct)) {
    return direct;
  }
  const pointerPath = join(hermesHome, "gateway.sock.path");
  if (existsSync(pointerPath)) {
    const target = readFileSync(pointerPath, "utf8").trim();
    if (isAbsolute(target) && existsSync(target)) {
      return target;
    }
  }
  throw new KotoTransportError(
    createKotoError(
      "internal_error",
      `Unable to locate Hermes gateway.sock (checked configured path and ${hermesHome})`,
      true,
      {
        hermesHome,
        ...(configuredPath !== undefined ? { configuredPath } : {}),
      },
    ),
  );
}

export class HermesControlSocketClient {
  private readonly hermesHome: string;
  private readonly configuredSocketPath?: string;
  private readonly timeoutMs: number;
  private nextRequestId = 1;

  constructor(options: HermesControlSocketOptions) {
    this.hermesHome = options.hermesHome;
    if (options.socketPath !== undefined) {
      this.configuredSocketPath = options.socketPath;
    }
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  resolveSocketPath(): string {
    return resolveHermesControlSocketPath(this.hermesHome, this.configuredSocketPath);
  }

  async identify(): Promise<HermesIdentifyResult> {
    const result = await this.call("identify");
    const pid = Number(result.pid);
    const instanceId = typeof result.instance_id === "string" ? result.instance_id : "";
    const apiOrigin =
      typeof result.api_origin === "string" ? assertLoopbackHttpOrigin(result.api_origin) : "";
    if (!Number.isInteger(pid) || pid <= 0 || instanceId.length === 0 || apiOrigin.length === 0) {
      throw new KotoTransportError(
        createKotoError("protocol_error", "Malformed Hermes identify response", true),
      );
    }
    const rawProfiles = Array.isArray(result.served_profiles) ? result.served_profiles : [];
    const servedProfiles = rawProfiles
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => ({
        profileId: String(item.profile_id ?? ""),
        home: String(item.home ?? ""),
      }));

    return {
      pid,
      instanceId,
      profile: typeof result.profile === "string" ? result.profile : "default",
      hermesHome: typeof result.hermes_home === "string" ? result.hermes_home : this.hermesHome,
      apiOrigin,
      state: typeof result.state === "string" ? result.state : "unknown",
      authorityEpoch: typeof result.authority_epoch === "number" ? result.authority_epoch : 1,
      runtimeProtocol: typeof result.runtime_protocol === "number" ? result.runtime_protocol : 1,
      servedProfiles,
      capabilities: Array.isArray(result.capabilities)
        ? result.capabilities.filter((v): v is string => typeof v === "string")
        : [],
      ...(typeof result.code_version === "string" ? { codeVersion: result.code_version } : {}),
    };
  }

  async resolveProfile(home: string = this.hermesHome): Promise<HermesResolvedEndpoint> {
    const result = await this.call("resolve-profile", { home });
    if (
      result.attachable !== true ||
      typeof result.endpoint !== "object" ||
      result.endpoint === null
    ) {
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Hermes profile "${home}" is not attachable (state=${String(result.state ?? "unknown")})`,
          true,
          {
            state: String(result.state ?? "unknown"),
            ...(typeof result.reason_code === "string" ? { reasonCode: result.reason_code } : {}),
          },
        ),
      );
    }
    const ep = result.endpoint as Record<string, unknown>;
    const apiOrigin = assertLoopbackHttpOrigin(String(ep.api_origin ?? ""));
    const wsUrl = assertLoopbackWsUrl(String(ep.ws_url ?? ""));
    const wsProtocol = String(ep.ws_protocol ?? "");
    const ticketProtocolPrefix = String(ep.ticket_protocol_prefix ?? "");

    if (wsProtocol !== HERMES_WS_PROTOCOL) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_incompatible",
          `Unexpected Hermes ws_protocol "${wsProtocol}", expected "${HERMES_WS_PROTOCOL}"`,
          false,
        ),
      );
    }
    if (ticketProtocolPrefix !== HERMES_TICKET_PROTOCOL_PREFIX) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_incompatible",
          `Unexpected Hermes ticket_protocol_prefix "${ticketProtocolPrefix}"`,
          false,
        ),
      );
    }

    return {
      profileId: String(ep.profile_id ?? home),
      instanceId: String(ep.instance_id ?? ""),
      authorityEpoch: typeof ep.authority_epoch === "number" ? ep.authority_epoch : 1,
      runtimeProtocol: typeof ep.runtime_protocol === "number" ? ep.runtime_protocol : 1,
      apiOrigin,
      wsUrl,
      wsProtocol,
      ticketProtocolPrefix,
      capabilities: Array.isArray(ep.capabilities)
        ? ep.capabilities.filter((v): v is string => typeof v === "string")
        : [],
    };
  }

  async mintSessionTicket(params: {
    readonly profileId: string;
    readonly instanceId: string;
    readonly purpose: HermesTicketPurpose;
    readonly refuseRestartWait?: boolean;
  }): Promise<HermesSessionTicket> {
    if (params.purpose !== "interactive" && params.purpose !== "native-http") {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Unsupported Hermes ticket purpose "${String(params.purpose)}"`,
          false,
        ),
      );
    }

    const reqParams: Record<string, unknown> = {
      profile_id: params.profileId,
      instance_id: params.instanceId,
      purpose: params.purpose,
    };
    if (params.refuseRestartWait === true) {
      reqParams.restart_wait = "refuse";
    }

    const result = await this.call("session-ticket", reqParams);
    const ticket = typeof result.ticket === "string" ? result.ticket : "";
    if (ticket.length === 0) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Hermes control socket returned empty ticket", true),
      );
    }

    return {
      ticket,
      expiresInSeconds:
        typeof result.expires_in_seconds === "number" ? result.expires_in_seconds : 30,
      instanceId: typeof result.instance_id === "string" ? result.instance_id : params.instanceId,
      profileId: typeof result.profile_id === "string" ? result.profile_id : params.profileId,
      runtimeProtocol: typeof result.runtime_protocol === "number" ? result.runtime_protocol : 1,
      purpose: params.purpose,
    };
  }

  async reloadPlugins(home: string) {
    const result = await this.call("reload-plugins", { home });
    if (
      !result.reloaded ||
      !Array.isArray(result.plugins) ||
      !result.plugins.includes("koto-context")
    )
      throw Error("请检查 Hermes 是否已启用 Koto 扩展。");
  }

  private call(
    verb: "reload-plugins" | "identify" | "resolve-profile" | "session-ticket",
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const socketPath = this.resolveSocketPath();
    const id = this.nextRequestId;
    this.nextRequestId += 1;

    const payload: Record<string, unknown> = {
      protocol: HERMES_CONTROL_PROTOCOL,
      id,
      verb,
      ...(params !== undefined ? { params } : {}),
    };
    const encoded = `${JSON.stringify(payload)}\n`;

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const socket = createConnection({ path: socketPath });
      let settled = false;
      let buffer = "";

      const finish = (fn: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        fn();
      };

      const timer = setTimeout(() => {
        finish(() => {
          reject(
            new KotoTransportError(
              createKotoError(
                "timeout",
                `Hermes control socket verb "${verb}" timed out after ${this.timeoutMs}ms`,
                true,
                { verb, socketPath },
              ),
            ),
          );
        });
      }, this.timeoutMs);
      timer.unref();

      socket.on("connect", () => {
        socket.write(encoded, "utf8");
      });

      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const newlineIdx = buffer.indexOf("\n");
        if (newlineIdx === -1) {
          return;
        }
        const line = buffer.slice(0, newlineIdx).trim();
        finish(() => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            reject(
              new KotoTransportError(
                createKotoError(
                  "protocol_error",
                  `Invalid JSON from Hermes control socket for verb "${verb}"`,
                  true,
                ),
              ),
            );
            return;
          }
          if (typeof parsed !== "object" || parsed === null) {
            reject(
              new KotoTransportError(
                createKotoError(
                  "protocol_error",
                  `Non-object reply from Hermes control socket for verb "${verb}"`,
                  true,
                ),
              ),
            );
            return;
          }
          const reply = parsed as Record<string, unknown>;
          if (reply.ok !== true) {
            const errorMsg =
              typeof reply.error === "string"
                ? reply.error
                : `Hermes control socket verb "${verb}" failed`;
            const isPermission = errorMsg.includes("PermissionError");
            reject(
              new KotoTransportError(
                createKotoError(
                  isPermission ? "forbidden" : "internal_error",
                  errorMsg,
                  !isPermission,
                  { verb },
                ),
              ),
            );
            return;
          }
          if (typeof reply.result !== "object" || reply.result === null) {
            reject(
              new KotoTransportError(
                createKotoError(
                  "protocol_error",
                  `Missing result object from Hermes control socket for verb "${verb}"`,
                  true,
                ),
              ),
            );
            return;
          }
          resolve(reply.result as Record<string, unknown>);
        });
      });

      socket.on("error", (err) => {
        finish(() => {
          reject(
            new KotoTransportError(
              createKotoError(
                "machine_disconnected",
                `Hermes control socket error on "${verb}": ${err.message}`,
                true,
                { verb, socketPath },
              ),
              { cause: err },
            ),
          );
        });
      });

      socket.on("end", () => {
        if (!settled) {
          finish(() => {
            reject(
              new KotoTransportError(
                createKotoError(
                  "protocol_error",
                  `Hermes control socket closed before replying to "${verb}"`,
                  true,
                  { verb },
                ),
              ),
            );
          });
        }
      });
    });
  }
}
