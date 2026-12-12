import { parseArgs as nodeParseArgs } from "node:util";
import {
  enrollRoleSchema,
  formatKotoUri,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
} from "@koto/protocol";
import { formatHostForUrl } from "@koto/transport";
import { runHubBackup, runHubRestore } from "./backup-restore.ts";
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

const CLI_BOOLEAN_OPTIONS = new Set(["json", "help", "include-attachments", "force"]);

const CLI_PARSE_OPTIONS = {
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
  "include-attachments": { type: "boolean", default: false },
  force: { type: "boolean", default: false },
  output: { type: "string", short: "o" },
  "data-dir": { type: "string" },
  "db-path": { type: "string" },
  "hermes-home": { type: "string" },
  host: { type: "string" },
  port: { type: "string" },
  "public-url": { type: "string" },
  "hub-url": { type: "string" },
  "trusted-proxies": { type: "string" },
  "drain-timeout-ms": { type: "string" },
  role: { type: "string" },
  "ttl-seconds": { type: "string" },
  label: { type: "string" },
} as const;

type ParsedCliValues = ReturnType<typeof parseCliArgs>["values"];

function normalizeBooleanAssignmentArgs(argv: readonly string[]): string[] {
  const normalized: string[] = [];
  let afterTerminator = false;
  for (const token of argv) {
    if (afterTerminator) {
      normalized.push(token);
      continue;
    }
    if (token === "--") {
      afterTerminator = true;
      normalized.push(token);
      continue;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const name = token.slice(2, eqIdx);
        const value = token.slice(eqIdx + 1).toLowerCase();
        if (CLI_BOOLEAN_OPTIONS.has(name)) {
          if (value === "true") {
            normalized.push(`--${name}`);
            continue;
          }
          if (value === "false") {
            normalized.push(`--no-${name}`);
            continue;
          }
        }
      }
    }
    normalized.push(token);
  }
  return normalized;
}

function parseCliArgs(argv: readonly string[]) {
  return nodeParseArgs({
    args: normalizeBooleanAssignmentArgs(argv),
    options: CLI_PARSE_OPTIONS,
    allowPositionals: true,
    allowNegative: true,
    strict: true,
  });
}

function readStringFlag(value: string | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readIntFlag(raw: string | undefined, key: string): number | undefined {
  const value = readStringFlag(raw);
  if (value === undefined) {
    return undefined;
  }
  if (!/^-?\d+$/.test(value)) {
    throw new Error(`Flag --${key} must be an integer, got "${value}"`);
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Flag --${key} must be an integer, got "${value}"`);
  }
  return parsed;
}

function buildConfigInputFromFlags(values: ParsedCliValues): HubConfigInput {
  const dataDir = readStringFlag(values["data-dir"]);
  const dbPath = readStringFlag(values["db-path"]);
  const hermesHome = readStringFlag(values["hermes-home"]);
  const host = readStringFlag(values.host);
  const port = readIntFlag(values.port, "port");
  const publicUrl = readStringFlag(values["public-url"]) ?? readStringFlag(values["hub-url"]);
  const trustedProxies = readStringFlag(values["trusted-proxies"]);
  const drainTimeoutMs = readIntFlag(values["drain-timeout-ms"], "drain-timeout-ms");

  return {
    ...(dataDir !== undefined ? { dataDir } : {}),
    ...(dbPath !== undefined ? { dbPath } : {}),
    ...(hermesHome !== undefined ? { hermesHome } : {}),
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
      "  backup [--output <path.tar.zst>]       Hot-backup Hub & Hermes SQLite/config into .tar.zst",
      "  restore <archive.tar.zst>              Offline-restore archive & forcibly rotate epochId",
      "  doctor                                 Run structured health & security diagnostics",
      "",
      "Common options:",
      "  --data-dir <path>                      Hub data directory (default: /data/hub)",
      "  --db-path <path>                       SQLite path (default: <data-dir>/hub.db)",
      "  --hermes-home <path>                   Hermes home directory (default: /data/hermes)",
      "  --host <host>                          Listen host (default: 127.0.0.1)",
      "  --port <port>                          Listen port (default: 8787)",
      "  --public-url <url>                     Public Hub URL (env: KOTO_PUBLIC_URL)",
      "  --trusted-proxies <csv>                Trusted proxy IP/CIDR allowlist (env: KOTO_TRUSTED_PROXIES)",
      "  --include-attachments                  Include /data/hub/attachments in backup archive",
      "  --force                                Allow restoring over a different hubId",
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

  try {
    const parsed = parseCliArgs(argv);
    const [command, subcommand] = parsed.positionals;

    if (command === undefined || command === "help" || parsed.values.help) {
      printUsage(io.stdout);
      return 0;
    }

    const configInput = buildConfigInputFromFlags(parsed.values);

    if (command === "doctor") {
      const report = runHubDoctor(configInput, env);
      if (parsed.values.json) {
        io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        io.stdout.write(formatHubDoctorReport(report));
      }
      return report.overallStatus === "fail" ? 1 : 0;
    }

    if (command === "enroll" && subcommand === "issue") {
      const rawRole = readStringFlag(parsed.values.role);
      const roleParsed = enrollRoleSchema.safeParse(rawRole);
      if (!roleParsed.success) {
        io.stderr.write(
          `Invalid or missing --role flag: expected "client" or "machine", got "${rawRole ?? ""}"\n`,
        );
        return 1;
      }

      const ttlSeconds =
        readIntFlag(parsed.values["ttl-seconds"], "ttl-seconds") ?? HUB_ENROLL_CODE_TTL_SECONDS;
      if (ttlSeconds <= 0 || ttlSeconds > HUB_ENROLL_CODE_MAX_TTL_SECONDS) {
        io.stderr.write(
          `Invalid --ttl-seconds: must be between 1 and ${HUB_ENROLL_CODE_MAX_TTL_SECONDS}\n`,
        );
        return 1;
      }

      const label = readStringFlag(parsed.values.label);
      const resolved = resolveHubConfig(configInput, env);
      const hubUrl =
        resolved.publicUrl ?? `http://${formatHostForUrl(resolved.host)}:${resolved.port}`;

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

        if (parsed.values.json) {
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

    if (command === "backup") {
      const outputPath = readStringFlag(parsed.values.output);
      const result = runHubBackup({
        ...(configInput.dataDir !== undefined ? { dataDir: configInput.dataDir } : {}),
        ...(configInput.dbPath !== undefined ? { dbPath: configInput.dbPath } : {}),
        ...(configInput.hermesHome !== undefined ? { hermesHome: configInput.hermesHome } : {}),
        ...(outputPath !== undefined ? { outputPath } : {}),
        includeAttachments: parsed.values["include-attachments"] === true,
        env,
      });

      if (parsed.values.json) {
        io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout.write(
          [
            `Backup created: ${result.outputPath}`,
            `  hubId:               ${result.hubId}`,
            `  epochId:             ${result.epochId}`,
            `  hubSeq:              ${result.hubSeq}`,
            `  sizeBytes:           ${result.sizeBytes}`,
            `  sha256:              ${result.sha256}`,
            `  includesAttachments: ${result.includesAttachments}`,
            `  files:               ${result.fileCount} (${result.sqliteDatabases.length} SQLite DBs)`,
            "",
          ].join("\n"),
        );
      }
      return 0;
    }

    if (command === "restore") {
      if (subcommand === undefined || subcommand.trim().length === 0) {
        io.stderr.write(
          "Missing backup archive path: usage `koto-hub restore <archive.tar.zst>`\n",
        );
        return 1;
      }

      const result = runHubRestore({
        archivePath: subcommand,
        ...(configInput.dataDir !== undefined ? { dataDir: configInput.dataDir } : {}),
        ...(configInput.dbPath !== undefined ? { dbPath: configInput.dbPath } : {}),
        ...(configInput.hermesHome !== undefined ? { hermesHome: configInput.hermesHome } : {}),
        force: parsed.values.force === true,
        env,
      });

      if (parsed.values.json) {
        io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout.write(
          [
            `Restore completed from: ${result.archivePath}`,
            `  hubId:               ${result.hubId}`,
            `  previousEpochId:     ${result.previousEpochId}`,
            `  newEpochId:          ${result.newEpochId} (forced rotation)`,
            `  includesAttachments: ${result.includesAttachments}`,
            `  restoredFiles:       ${result.restoredFileCount} (${result.restoredSqliteDatabases.length} SQLite DBs)`,
            "",
          ].join("\n"),
        );
      }
      return 0;
    }

    if (command === "serve") {
      const resolved = resolveHubConfig(configInput, env);
      const daemon = new HubDaemon({
        dataDir: resolved.dataDir,
        dbPath: resolved.dbPath,
        attachmentsDir: resolved.attachmentsDir,
        host: resolved.host,
        port: resolved.port,
        ...(resolved.publicUrl !== undefined ? { publicUrl: resolved.publicUrl } : {}),
        trustedProxies: resolved.trustedProxyRaw,
        drainTimeoutMs: resolved.drainTimeoutMs,
        version: resolved.version,
        hermesEnabled: resolved.hermesEnabled,
        hermesBin: resolved.hermesBin,
        hermesHome: resolved.hermesHome,
        hermesManagedDir: resolved.hermesManagedDir,
        ...(resolved.hermesManagedPluginsDir !== undefined
          ? { hermesManagedPluginsDir: resolved.hermesManagedPluginsDir }
          : {}),
        hermesGatewaySocketPath: resolved.hermesGatewaySocketPath,
        hermesEnv: env,
        ...(resolved.apns.configured
          ? {
              apns: {
                enabled: resolved.apns.enabled,
                ...(resolved.apns.teamId !== undefined ? { teamId: resolved.apns.teamId } : {}),
                ...(resolved.apns.keyId !== undefined ? { keyId: resolved.apns.keyId } : {}),
                ...(resolved.apns.bundleId !== undefined
                  ? { bundleId: resolved.apns.bundleId }
                  : {}),
                environment: resolved.apns.environment,
                ...(resolved.apns.privateKeyPath !== undefined
                  ? { privateKeyPath: resolved.apns.privateKeyPath }
                  : {}),
                ...(resolved.apns.privateKeyPem !== undefined
                  ? { privateKeyPem: resolved.apns.privateKeyPem }
                  : {}),
              },
            }
          : {}),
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
