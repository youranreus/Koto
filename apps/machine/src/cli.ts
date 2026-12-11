import { MachineDaemon } from "./daemon.ts";
import { MachineExitError } from "./fs-atomic.ts";

export async function runMachineCli(): Promise<void> {
  const baseDir = process.env.KOTO_HOME;
  const portRaw = process.env.KOTO_MACHINE_PORT;
  const drainTimeoutRaw = process.env.KOTO_MACHINE_DRAIN_TIMEOUT_MS;
  const skipShellRefresh = process.env.KOTO_MACHINE_SKIP_SHELL_REFRESH === "1";
  const skipHarnessProbe = skipShellRefresh || process.env.KOTO_MACHINE_SKIP_HARNESS_PROBE === "1";

  const port = portRaw !== undefined ? Number.parseInt(portRaw, 10) : undefined;
  const drainTimeoutMs =
    drainTimeoutRaw !== undefined ? Number.parseInt(drainTimeoutRaw, 10) : undefined;

  const daemon = new MachineDaemon({
    ...(baseDir !== undefined ? { baseDir } : {}),
    ...(port !== undefined && Number.isInteger(port) ? { port } : {}),
    ...(drainTimeoutMs !== undefined && Number.isInteger(drainTimeoutMs) ? { drainTimeoutMs } : {}),
    ...(skipShellRefresh ? { shellCapturer: async () => ({}) } : {}),
    autoProbeHarnessesOnStart: !skipHarnessProbe,
  });

  const handleSignal = (signal: NodeJS.Signals): void => {
    void daemon
      .shutdown({ reason: signal })
      .then(() => {
        process.exit(0);
      })
      .catch(() => {
        process.exit(1);
      });
  };

  process.on("SIGTERM", () => handleSignal("SIGTERM"));
  process.on("SIGINT", () => handleSignal("SIGINT"));

  try {
    const discovery = await daemon.start();
    process.stdout.write(`${JSON.stringify({ event: "ready", discovery })}\n`);
  } catch (err) {
    if (err instanceof MachineExitError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(err.exitCode);
    }
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

const isMainModule =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cli.ts") || process.argv[1].endsWith("/cli.js"));

if (isMainModule) {
  void runMachineCli();
}
