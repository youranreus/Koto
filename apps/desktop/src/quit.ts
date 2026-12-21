import type { ChildProcess } from "node:child_process";
import { type LocalConnection, preflightLocalStop, requestLocalStop } from "@koto/client-core";
import type { MachineDrainPreflight } from "@koto/protocol";

export type QuitKey = "down" | "repeat" | "up" | "cancel" | "releaseCommand";
export function quitGesture(
  show: (title: string, detail?: string) => void,
  confirm: () => void,
  impact: () => Promise<string>,
) {
  const prompt = "按住或再次按 ⌘Q 退出";
  let hold: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let released = false;
  function cancel() {
    clearTimeout(hold);
    clearTimeout(timeout);
    if (timeout) show("");
    timeout = undefined;
    released = false;
  }
  function finish() {
    cancel();
    confirm();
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
      if (released) finish();
      return;
    }
    released = false;
    show(prompt);
    hold = setTimeout(finish, 1000);
    const attempt = setTimeout(cancel, 2000);
    timeout = attempt;
    void impact().then((detail) => {
      if (detail && timeout === attempt) show(prompt, detail);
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
