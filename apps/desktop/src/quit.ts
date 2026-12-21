import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type LocalConnection, preflightLocalStop, requestLocalStop } from "@koto/client-core";
import type { MachineDrainPreflight } from "@koto/protocol";

export type QuitKey = "down" | "repeat" | "up" | "cancel" | "releaseCommand";
export function quitGesture(
  show: (title: string, detail?: string) => void,
  confirm: () => void,
  impact: () => Promise<string>,
  verify: (warned: string, signal: AbortSignal) => Promise<string>,
) {
  const prompt = "按住或再次按 ⌘Q 退出";
  let hold: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let slow: ReturnType<typeof setTimeout> | undefined;
  let released = false;
  let validation: AbortController | undefined;
  let pending = false;
  let requested = false;
  let warned = "";
  function cancel() {
    validation?.abort();
    validation = undefined;
    clearTimeout(hold);
    clearTimeout(timeout);
    clearTimeout(slow);
    if (timeout) show("");
    timeout = undefined;
    released = pending = requested = false;
    warned = "";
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
      .catch(() => uncertain)
      .then((detail) => {
        if (check.signal.aborted) return;
        validation = undefined;
        if (detail && !(detail === uncertain && warned === uncertain)) {
          warned = detail;
          show(prompt, detail);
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
      warned = uncertain;
      show(prompt, warned);
    }, 400);
    void impact()
      .catch(() => uncertain)
      .then((detail) => {
        if (timeout !== attempt || !pending) return;
        clearTimeout(slow);
        pending = false;
        warned = detail;
        if (warned) show(prompt, warned);
        else if (requested) finish();
      });
  };
}

export const uncertain = "暂时无法确认本机后台服务的状态，退出可能中断工作。";
export function quitImpact(state?: MachineDrainPreflight) {
  if (!state) return uncertain;
  const work = [
    state.activeTurns && `${state.activeTurns} 个任务`,
    state.pendingApprovals && `${state.pendingApprovals} 项待审批操作`,
    state.activeTerminals && `${state.activeTerminals} 个活跃终端`,
    state.inFlight && `${state.inFlight} 项进行中的操作`,
  ].filter(Boolean);
  return work.length ? `将中断 ${work.join("、")}` : "";
}

// Hold admission closed while comparing the live impact with the warning
// the user actually saw. A new warning always requires another gesture.
export async function verifyQuit(connection: LocalConnection, warned: string, signal: AbortSignal) {
  const send = connection.requestDrain?.bind(connection);
  if (!send || signal.aborted) return uncertain;
  const lease = randomUUID();
  // The probe owns its lease. Disconnecting also releases it if a request hangs.
  const disconnect = () => connection.close();
  signal.addEventListener("abort", disconnect, { once: true });
  let held = false;
  try {
    if ((await send({ action: "begin", lease, wait: true })) !== "started" || signal.aborted)
      return uncertain;
    held = true;
    const state = await preflightLocalStop(connection);
    if (!state?.draining || signal.aborted) return uncertain;
    const detail = quitImpact(state);
    if (detail && detail !== warned) return detail;
    const accepted =
      (await send({
        action: "commit",
        lease,
        ...(detail ? { confirmInterrupt: true as const } : {}),
      })) === "accepted";
    held = !accepted;
    return accepted ? "" : uncertain;
  } finally {
    if (held && !signal.aborted && connection.connected)
      await send({ action: "cancel", lease }).catch(() => {});
    signal.removeEventListener("abort", disconnect);
  }
}

export async function allowQuit(connection: LocalConnection, ask: (detail: string) => boolean) {
  // Commit an idle stop atomically. If work arrived meanwhile, show its fresh count.
  if ((await requestLocalStop(connection)) === "accepted") return true;
  return ask(quitImpact(await preflightLocalStop(connection)) || uncertain);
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
