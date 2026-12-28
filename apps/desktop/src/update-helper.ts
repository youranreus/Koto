import { monitorRestart } from "./update-monitor.ts";
import type { RestartPlan } from "./update-supervisor.ts";

process.once(
  "message",
  (plan: RestartPlan & { parent: number }) =>
    void monitorRestart(plan).catch(() => {
      process.exitCode = 1;
    }),
);
process.send?.("ready");
