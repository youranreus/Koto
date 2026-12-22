import type { SessionPlanStep } from "@koto/protocol";

export const planStatusLabels = { completed: "已完成", in_progress: "进行中", pending: "待处理" };

export function completedStepCount(steps: readonly SessionPlanStep[]) {
  return steps.filter((s) => s.status === "completed").length;
}
