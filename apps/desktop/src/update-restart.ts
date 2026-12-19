import { createHash, randomBytes } from "node:crypto";

export type RestartAction = "restore" | "reconnect" | "none";
const prefix = "--koto-update-restart=";
// A recovery receipt on disk alone must never re-enable a login item.
// Bind this particular relaunch to its version, backup and original service state.
function proof(value: string, version: string, backup: string) {
  return createHash("sha256")
    .update(JSON.stringify([value, version, backup]))
    .digest("hex");
}
export function restartTicket(action: RestartAction, version: string, backup: string) {
  const argument = `${prefix + action}-${randomBytes(32).toString("hex")}`;
  return { argument, proof: proof(argument, version, backup) };
}
export function matchRestart(
  args: string[],
  version: string,
  marker: { phase?: string; version: string; backup: string; proof?: string },
) {
  if (marker.phase !== "restarting" || version !== marker.version || !marker.proof) return;
  const argument = args.find((arg) => arg.startsWith(prefix));
  if (!argument || proof(argument, version, marker.backup) !== marker.proof) return;
  const action = argument.slice(prefix.length).split("-")[0];
  if (action === "restore" || action === "reconnect" || action === "none") return action;
}
