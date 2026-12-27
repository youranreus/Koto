import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type LocalConnection, preflightLocalStop, requestLocalStop } from "@koto/client-core";
import { type MachineDrainPreflight, machineDrainBusy } from "@koto/protocol";

// Preflight exposes counts only. A replacement task in the same category
// with unchanged counts cannot be distinguished by this protocol.
export type QuitImpact = Omit<MachineDrainPreflight, "draining"> | "unknown" | null;
export type QuitKey = "down" | "repeat" | "up" | "cancel" | "releaseCommand";
export function quitGesture(
  show: (title: string, detail?: string) => void,
  confirm: () => void,
  impact: () => Promise<QuitImpact>,
  verify: (warned: QuitImpact, signal: AbortSignal) => Promise<QuitImpact>,
) {
  const prompt = "按住或再次按 ⌘Q 退出";
  let hold: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let slow: ReturnType<typeof setTimeout> | undefined;
  let released = false;
  let validation: AbortController | undefined;
  let pending = false;
  let requested = false;
  let warned: QuitImpact = null;
  function cancel() {
    validation?.abort();
    validation = undefined;
    clearTimeout(hold);
    clearTimeout(timeout);
    clearTimeout(slow);
    if (timeout) show("");
    timeout = undefined;
    released = pending = requested = false;
    warned = null;
  }
  function finish() {
    if (!timeout) return;
    if (pending) {
      requested = true;
      return;
    }
    if (validation) return;
    const check = new AbortController();
    validation = check;
    void verify(warned, check.signal)
      .catch(() => "unknown" as const)
      .then((detail) => {
        if (check.signal.aborted) return;
        validation = undefined;
        if (detail && !(detail === "unknown" && warned === "unknown")) {
          warned = detail;
          show(prompt, impactText(detail));
          return;
        }
        cancel();
        confirm();
      });
  }
  return (key: QuitKey) => {
    if (key === "repeat") return;
    if (key === "cancel") return cancel();
    if (key !== "down") {
      clearTimeout(hold);
      if (key === "up") released = true;
      return;
    }
    if (timeout) {
      if (released) {
        released = false;
        finish();
      }
      return;
    }
    released = false;
    show(prompt);
    hold = setTimeout(finish, 1000);
    const attempt = setTimeout(cancel, 2000);
    timeout = attempt;
    pending = true;
    // A slow local service must not leave a blank second line indefinitely.
    // An early second press can only carry over if the probe found no work.
    slow = setTimeout(() => {
      pending = false;
      warned = "unknown";
      show(prompt, impactText(warned));
    }, 400);
    void impact()
      .catch(() => "unknown" as const)
      .then((detail) => {
        if (timeout !== attempt || !pending) return;
        clearTimeout(slow);
        pending = false;
        warned = detail;
        if (warned) show(prompt, impactText(warned));
        else if (requested) finish();
      });
  };
}

export const uncertain = "暂时无法确认本机后台服务的状态，退出可能中断工作。";
export function quitImpact(state?: MachineDrainPreflight): QuitImpact {
  if (!state) return "unknown";
  if (!machineDrainBusy(state)) return null;
  const { activeTurns, pendingApprovals, activeTerminals, inFlight } = state;
  return { activeTurns, pendingApprovals, activeTerminals, inFlight };
}

function impactText(state: QuitImpact) {
  if (state === "unknown") return uncertain;
  if (!state) return "";
  const work = describeLocalWork(state);
  return work ? `将中断 ${work}` : "";
}

export function describeLocalWork(state: Omit<MachineDrainPreflight, "draining">) {
  return [
    state.activeTurns && `${state.activeTurns} 个任务`,
    state.pendingApprovals && `${state.pendingApprovals} 项待处理请求`,
    state.activeTerminals && `${state.activeTerminals} 个活跃终端`,
    state.inFlight && `${state.inFlight} 项进行中的操作`,
  ]
    .filter(Boolean)
    .join("、");
}

// Hold admission closed while comparing the live impact with the warning
// the user actually saw. A new warning always requires another gesture.
export async function verifyQuit(
  connection: LocalConnection,
  warned: QuitImpact,
  signal: AbortSignal,
): Promise<QuitImpact> {
  const send = connection.requestDrain?.bind(connection);
  if (!send || signal.aborted) return "unknown";
  const lease = randomUUID();
  // The probe owns its lease. Disconnecting also releases it if a request hangs.
  const disconnect = () => connection.close();
  signal.addEventListener("abort", disconnect, { once: true });
  let held = false;
  try {
    if ((await send({ action: "begin", lease, wait: true })) !== "started" || signal.aborted)
      return "unknown";
    held = true;
    const state = await preflightLocalStop(connection);
    if (!state?.draining || signal.aborted) return "unknown";
    const detail = quitImpact(state);
    if (
      detail &&
      (!warned ||
        warned === "unknown" ||
        state.activeTurns !== warned.activeTurns ||
        state.pendingApprovals !== warned.pendingApprovals ||
        state.activeTerminals !== warned.activeTerminals ||
        state.inFlight !== warned.inFlight)
    )
      return detail;
    const accepted =
      (await send({
        action: "commit",
        lease,
        ...(detail ? { confirmInterrupt: true as const } : {}),
      })) === "accepted";
    held = !accepted;
    return accepted ? null : "unknown";
  } finally {
    if (held && !signal.aborted && connection.connected)
      await send({ action: "cancel", lease }).catch(() => {});
    signal.removeEventListener("abort", disconnect);
  }
}

export async function allowQuit(connection: LocalConnection, ask: (detail: string) => boolean) {
  // Commit an idle stop atomically. If work arrived meanwhile, show its fresh count.
  if ((await requestLocalStop(connection)) === "accepted") return true;
  return ask(impactText(quitImpact(await preflightLocalStop(connection))) || uncertain);
}

export async function stopDesktopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}
