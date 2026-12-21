import { parseArgs as nodeParseArgs } from "node:util";
import { MachineDaemon } from "./daemon.ts";
import { formatMachineDoctorReport, runMachineDoctor } from "./doctor.ts";
import { MachineExitError } from "./fs-atomic.ts";
import { enrollMachineWithHub } from "./hub-credentials.ts";
import { ensureProcessOutboundStabilityPatches } from "./outbound-stability.ts";
import {
  runMachinePanicClear,
  runMachinePanicStatus,
  runMachinePanicTrigger,
} from "./panic-cli.ts";

export interface MachineCliIo {
  readonly stdout: { write(chunk: string): boolean };
  readonly stderr: { write(chunk: string): boolean };
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchFn?: typeof fetch;
}

const CLI_BOOLEAN_OPTIONS = new Set(["json", "help", "force", "check-hub", "clear", "status"]);

const CLI_PARSE_OPTIONS = {
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
  force: { type: "boolean", default: false },
  "check-hub": { type: "boolean", default: true },
  clear: { type: "boolean", default: false },
  status: { type: "boolean", default: false },
  "base-dir": { type: "string" },
  name: { type: "string" },
  reason: { type: "string" },
  port: { type: "string" },
  "drain-timeout-ms": { type: "string" },
} as const;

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

function printUsage(stdout: { write(chunk: string): boolean }): void {
  stdout.write(
    [
      "Usage: koto-machine [command] [options]",
      "",
      "Commands:",
      "  serve                                  Start the koto-machine daemon (default)",
      "  enroll <koto://enroll?...>             Pair this machine with a Hub using a one-time machine code",
      "  doctor                                 Check directory permissions, lock, shell env, Harnesses & Hub",
      "  panic [trigger|status|clear]           Offline emergency kill switch: lock read-only & interrupt Mind sessions",
      "",
      "Options:",
      "  --base-dir <path>                      Override ~/.koto base directory (env: KOTO_HOME)",
      "  --name <name>                          Machine display name (for enroll)",
      "  --reason <text>                        Audit reason for panic trigger/clear",
      "  --clear                                Alias for `panic clear`",
      "  --status                               Alias for `panic status`",
      "  --force                                Replace existing Hub credentials on enroll",
      "  --no-check-hub                         Skip live /healthz probe in doctor",
      "  --port <port>                          Local loopback listen port (serve)",
      "  --drain-timeout-ms <ms>                Graceful shutdown drain timeout (serve)",
      "  --json                                 Output structured JSON where supported",
      "",
    ].join("\n"),
  );
}

export async function runMachineCli(
  argv: readonly string[] = process.argv.slice(2),
  io: MachineCliIo = { stdout: process.stdout, stderr: process.stderr, env: process.env },
): Promise<number> {
  const env = io.env ?? process.env;
  ensureProcessOutboundStabilityPatches();

  try {
    const parsed = nodeParseArgs({
      args: normalizeBooleanAssignmentArgs(argv),
      options: CLI_PARSE_OPTIONS,
      allowPositionals: true,
      allowNegative: true,
      strict: true,
    });

    const [command, arg1] = parsed.positionals;

    if (parsed.values.help || command === "help") {
      printUsage(io.stdout);
      return 0;
    }

    const baseDir = readStringFlag(parsed.values["base-dir"]) ?? env.KOTO_HOME;

    if (command === "enroll") {
      if (arg1 === undefined || arg1.trim().length === 0) {
        io.stderr.write("Missing enrollment URI. Usage: koto-machine enroll <koto://enroll?...>\n");
        return 1;
      }
      const deviceName = readStringFlag(parsed.values.name);
      const result = await enrollMachineWithHub({
        enrollUri: arg1,
        ...(baseDir !== undefined ? { baseDir } : {}),
        ...(deviceName !== undefined ? { deviceName } : {}),
        force: parsed.values.force,
        ...(io.fetchFn !== undefined ? { fetchFn: io.fetchFn } : {}),
      });

      if (parsed.values.json) {
        io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout.write(
          [
            `Enrolled machine "${result.deviceName}" (${result.machineId}) with Hub ${result.hubUrl}`,
            `  Hub ID:      ${result.hubId}`,
            `  WSS URL:     ${result.wsUrl}`,
            `  Credentials: ${result.credentialsPath} (0600)`,
            "",
          ].join("\n"),
        );
      }
      return 0;
    }

    if (command === "doctor") {
      const report = await runMachineDoctor({
        ...(baseDir !== undefined ? { baseDir } : {}),
        env,
        checkHub: parsed.values["check-hub"],
        ...(io.fetchFn !== undefined ? { fetchFn: io.fetchFn } : {}),
      });

      if (parsed.values.json) {
        io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        io.stdout.write(formatMachineDoctorReport(report));
      }
      return report.overallStatus === "fail" ? 1 : 0;
    }

    if (command === "panic") {
      const reason = readStringFlag(parsed.values.reason);
      const sub =
        arg1 ?? (parsed.values.clear ? "clear" : parsed.values.status ? "status" : "trigger");

      if (sub === "status") {
        const result = await runMachinePanicStatus({
          ...(baseDir !== undefined ? { baseDir } : {}),
        });
        if (parsed.values.json) {
          io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          io.stdout.write(
            [
              `Panic Stop: ${result.locked ? "LOCKED (read-only)" : "INACTIVE"}`,
              `  Lock file:      ${result.panicLockPath}`,
              `  Daemon running: ${result.daemonRunning ? "yes" : "no"}`,
              ...(result.panic.reason !== undefined
                ? [`  Reason:         ${result.panic.reason}`]
                : []),
              ...(result.panic.triggeredAt !== undefined
                ? [`  Triggered at:   ${result.panic.triggeredAt}`]
                : []),
              "",
            ].join("\n"),
          );
        }
        return 0;
      }

      if (sub === "clear") {
        const result = await runMachinePanicClear({
          ...(baseDir !== undefined ? { baseDir } : {}),
          ...(reason !== undefined ? { reason } : {}),
        });
        if (parsed.values.json) {
          io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          io.stdout.write(
            [
              result.wasLocked
                ? "Panic Stop CLEARED: panic.lock removed and Machine unlocked."
                : "Panic Stop was already inactive (no panic.lock present).",
              `  Lock file:       ${result.panicLockPath}`,
              `  Daemon notified: ${result.daemonNotified ? "yes" : "no (offline)"}`,
              "",
            ].join("\n"),
          );
        }
        return 0;
      }

      if (sub === "trigger") {
        const result = await runMachinePanicTrigger({
          ...(baseDir !== undefined ? { baseDir } : {}),
          ...(reason !== undefined ? { reason } : {}),
        });
        if (parsed.values.json) {
          io.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          io.stdout.write(
            [
              "PANIC STOP ACTIVATED: Machine locked to read-only.",
              `  Lock file:              ${result.panicLockPath} (0600)`,
              `  Daemon notified:        ${result.daemonNotified ? "yes" : "no (offline)"}`,
              `  Interrupted Mind runs:  ${result.interruptedSessionIds.length}`,
              `  Preserved human runs:   ${result.skippedHumanSessionIds.length}`,
              "",
            ].join("\n"),
          );
        }
        return 0;
      }

      io.stderr.write(
        `Unknown panic subcommand: "${sub}". Usage: koto-machine panic [trigger|status|clear]\n`,
      );
      return 1;
    }

    if (command === undefined || command === "serve") {
      const portRaw = readStringFlag(parsed.values.port) ?? env.KOTO_MACHINE_PORT;
      const drainTimeoutRaw =
        readStringFlag(parsed.values["drain-timeout-ms"]) ?? env.KOTO_MACHINE_DRAIN_TIMEOUT_MS;
      const skipShellRefresh = env.KOTO_MACHINE_SKIP_SHELL_REFRESH === "1";
      const skipHarnessProbe = skipShellRefresh || env.KOTO_MACHINE_SKIP_HARNESS_PROBE === "1";

      const port = readIntFlag(portRaw, "port");
      const drainTimeoutMs = readIntFlag(drainTimeoutRaw, "drain-timeout-ms");
      const managedBy = env.KOTO_MACHINE_MANAGED_BY === "app" ? "app" : "cli";
      const executablePath = readStringFlag(env.KOTO_MACHINE_EXECUTABLE_PATH) ?? process.argv[1];
      const version = readStringFlag(env.KOTO_MACHINE_VERSION);

      let resolveExitFromRpc: ((code: number) => void) | null = null;
      const daemon = new MachineDaemon({
        ...(baseDir !== undefined ? { baseDir } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(drainTimeoutMs !== undefined ? { drainTimeoutMs } : {}),
        ...(skipShellRefresh ? { shellCapturer: async () => ({}) } : {}),
        autoProbeHarnessesOnStart: !skipHarnessProbe,
        managedBy,
        ...(executablePath !== undefined ? { executablePath } : {}),
        ...(version !== undefined ? { version } : {}),
        onShutdownRequested: () => {
          resolveExitFromRpc?.(0);
        },
      });

      const desktop = managedBy === "app" ? Number(env.KOTO_DESKTOP_PID) : 0;
      if (desktop && desktop !== process.ppid) return 1;
      // Also cover a blocked startup before the signal handlers are ready.
      const starting = desktop
        ? setInterval(() => {
            if (process.ppid !== desktop) process.exit(1);
          }, 250).unref()
        : undefined;
      const discovery = await daemon.start().finally(() => clearInterval(starting));
      io.stdout.write(`${JSON.stringify({ event: "ready", discovery })}\n`);

      return await new Promise<number>((resolveExit) => {
        // execv preserves the launcher PID. Reparenting also covers a desktop
        // crash or SIGKILL, where no quit callback or IPC can run.
        const watch = desktop
          ? setInterval(() => {
              if (process.ppid === desktop) return;
              clearInterval(watch);
              setTimeout(() => process.exit(1), 10000).unref();
              handleSignal("SIGTERM");
            }, 250).unref()
          : undefined;
        let exiting = false;
        const finish = (code: number): void => {
          if (exiting) {
            return;
          }
          clearInterval(watch);
          exiting = true;
          process.off("SIGTERM", onTerm);
          process.off("SIGINT", onInt);
          resolveExit(code);
        };
        resolveExitFromRpc = (code: number) => {
          void daemon
            .shutdown({ reason: "rpc_shutdown" })
            .then(() => finish(code))
            .catch(() => finish(1));
        };
        const handleSignal = (signal: NodeJS.Signals): void => {
          if (exiting) {
            return;
          }
          clearInterval(watch);
          exiting = true;
          process.off("SIGTERM", onTerm);
          process.off("SIGINT", onInt);
          void daemon
            .shutdown({ reason: signal })
            .then(() => resolveExit(0))
            .catch(() => resolveExit(1));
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
    if (err instanceof MachineExitError) {
      io.stderr.write(`${err.message}\n`);
      return err.exitCode;
    }
    io.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cli.ts") || process.argv[1].endsWith("/cli.js"));

if (isMainModule) {
  void runMachineCli(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
