import {
  enrollRoleSchema,
  formatKotoUri,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
} from "@koto/protocol";
import { type HubConfigInput, resolveHubConfig } from "./config.ts";
import { HubDaemon } from "./daemon.ts";
import { formatHubDoctorReport, runHubDoctor } from "./doctor.ts";
import { renderQrTerminal } from "./qr.ts";
import { HubStore } from "./store.ts";

export interface HubCliIo {
  readonly stdout: { write(chunk: string): boolean };
  readonly stderr: { write(chunk: string): boolean };
  readonly env?: NodeJS.ProcessEnv;
}

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Map<string, string | boolean>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }
    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eqIdx = body.indexOf("=");
      if (eqIdx !== -1) {
        flags.set(body.slice(0, eqIdx), body.slice(eqIdx + 1));
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags.set(body, next);
          i += 1;
        } else {
          flags.set(body, true);
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function readStringFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const value = flags.get(key);
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readIntFlag(flags: Map<string, string | boolean>, key: string): number | undefined {
  const raw = readStringFlag(flags, key);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Flag --${key} must be an integer, got "${raw}"`);
  }
  return parsed;
}

function buildConfigInputFromFlags(flags: Map<string, string | boolean>): HubConfigInput {
  const dataDir = readStringFlag(flags, "data-dir");
  const dbPath = readStringFlag(flags, "db-path");
  const host = readStringFlag(flags, "host");
  const port = readIntFlag(flags, "port");
  const publicUrl = readStringFlag(flags, "public-url") ?? readStringFlag(flags, "hub-url");
  const trustedProxies = readStringFlag(flags, "trusted-proxies");
  const drainTimeoutMs = readIntFlag(flags, "drain-timeout-ms");

  return {
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(dbPath !== undefined ? { dbPath } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(publicUrl !== undefined ? { publicUrl } : {}),
    ...(trustedProxies !== undefined ? { trustedProxies } : {}),
    ...(drainTimeoutMs !== undefined ? { drainTimeoutMs } : {}),
  };
}

function printUsage(stdout: { write(chunk: string): boolean }): void {
  stdout.write(
    [
      "Usage: koto-hub <command> [options]",
      "",
      "Commands:",
      "  serve                                  Start the koto-hub daemon",
      "  enroll issue --role client|machine     Issue a one-time 10m enroll code & render QR",
      "  doctor                                 Run structured health & security diagnostics",
      "",
      "Common options:",
      "  --data-dir <path>                      Hub data directory (default: /data/hub)",
      "  --db-path <path>                       SQLite path (default: <data-dir>/hub.db)",
      "  --host <host>                          Listen host (default: 127.0.0.1)",
      "  --port <port>                          Listen port (default: 8787)",
      "  --public-url <url>                     Public Hub URL (env: KOTO_PUBLIC_URL)",
      "  --trusted-proxies <csv>                Trusted proxy IP/CIDR allowlist (env: KOTO_TRUSTED_PROXIES)",
      "  --json                                 Output structured JSON where supported",
      "",
    ].join("\n"),
  );
}

export async function runHubCli(
  argv: readonly string[],
  io: HubCliIo = { stdout: process.stdout, stderr: process.stderr, env: process.env },
): Promise<number> {
  const env = io.env ?? process.env;
  const parsed = parseArgs(argv);
  const [command, subcommand] = parsed.positionals;

  if (command === undefined || command === "help" || parsed.flags.has("help")) {
    printUsage(io.stdout);
    return 0;
  }

  try {
    const configInput = buildConfigInputFromFlags(parsed.flags);

    if (command === "doctor") {
      const report = runHubDoctor(configInput, env);
      if (parsed.flags.get("json") === true) {
        io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        io.stdout.write(formatHubDoctorReport(report));
      }
      return report.overallStatus === "fail" ? 1 : 0;
    }

    if (command === "enroll" && subcommand === "issue") {
      const rawRole = readStringFlag(parsed.flags, "role");
      const roleParsed = enrollRoleSchema.safeParse(rawRole);
      if (!roleParsed.success) {
        io.stderr.write(
          `Invalid or missing --role flag: expected "client" or "machine", got "${rawRole ?? ""}"\n`,
        );
        return 1;
      }

      const ttlSeconds = readIntFlag(parsed.flags, "ttl-seconds") ?? HUB_ENROLL_CODE_TTL_SECONDS;
      if (ttlSeconds <= 0 || ttlSeconds > HUB_ENROLL_CODE_MAX_TTL_SECONDS) {
        io.stderr.write(
          `Invalid --ttl-seconds: must be between 1 and ${HUB_ENROLL_CODE_MAX_TTL_SECONDS}\n`,
        );
        return 1;
      }

      const label = readStringFlag(parsed.flags, "label");
      const resolved = resolveHubConfig(configInput, env);
      const hubUrl = resolved.publicUrl ?? `http://${resolved.host}:${resolved.port}`;

      const store = new HubStore({ dbPath: resolved.dbPath, appVersion: resolved.version });
      try {
        const issued = store.issueEnrollCode({
          role: roleParsed.data,
          issuedBy: "cli",
          ttlSeconds,
          ...(label !== undefined ? { label } : {}),
        });

        const enrollUri = formatKotoUri({
          kind: "enroll",
          hub: hubUrl,
          code: issued.code,
          role: issued.role,
        });
        const qr = renderQrTerminal(enrollUri);

        if (parsed.flags.get("json") === true) {
          io.stdout.write(
            `${JSON.stringify(
              {
                role: issued.role,
                code: issued.code,
                enrollUri,
                hubUrl,
                expiresAt: issued.expiresAt,
                ttlSeconds: issued.ttlSeconds,
                ...(issued.label !== undefined ? { label: issued.label } : {}),
                qr,
              },
              null,
              2,
            )}\n`,
          );
        } else {
          io.stdout.write(
            [
              `Issued one-time ${issued.role} enrollment code (expires ${issued.expiresAt}):`,
              "",
              `  URI:  ${enrollUri}`,
              `  Code: ${issued.code}`,
              "",
              qr,
              "",
            ].join("\n"),
          );
        }
        return 0;
      } finally {
        store.close();
      }
    }

    if (command === "serve") {
      const resolved = resolveHubConfig(configInput, env);
      const daemon = new HubDaemon({
        dataDir: resolved.dataDir,
        dbPath: resolved.dbPath,
        host: resolved.host,
        port: resolved.port,
        ...(resolved.publicUrl !== undefined ? { publicUrl: resolved.publicUrl } : {}),
        trustedProxies: resolved.trustedProxyRaw,
        drainTimeoutMs: resolved.drainTimeoutMs,
        version: resolved.version,
      });

      const listen = await daemon.start();
      io.stdout.write(`${JSON.stringify({ event: "ready", hub: listen })}\n`);

      return await new Promise<number>((resolveExit) => {
        let exiting = false;
        const handleSignal = (signal: NodeJS.Signals): void => {
          if (exiting) {
            return;
          }
          exiting = true;
          process.off("SIGTERM", onTerm);
          process.off("SIGINT", onInt);
          void daemon
            .shutdown({ reason: signal })
            .then(() => resolveExit(0))
            .catch((err) => {
              io.stderr.write(
                `Hub shutdown error: ${err instanceof Error ? err.message : String(err)}\n`,
              );
              resolveExit(1);
            });
        };
        const onTerm = (): void => handleSignal("SIGTERM");
        const onInt = (): void => handleSignal("SIGINT");
        process.on("SIGTERM", onTerm);
        process.on("SIGINT", onInt);
      });
    }

    io.stderr.write(`Unknown command: "${parsed.positionals.join(" ")}"\n`);
    printUsage(io.stderr);
    return 1;
  } catch (err) {
    io.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cli.ts") || process.argv[1].endsWith("/cli.js"));

if (isMainModule) {
  void runHubCli(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
