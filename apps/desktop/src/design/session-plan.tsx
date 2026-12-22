import { Icon } from "@koto/design";
import type { SessionPlanStep } from "@koto/protocol";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { completedStepCount, planStatusLabels } from "../session-plan-summary.ts";
import "./session-plan.css";

function PlanCount({ value, reduce }: { value: number; reduce: boolean }) {
  return (
    <span className="sessionPlanCount">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={value}
          initial={{ y: "100%" }}
          animate={{ y: 0 }}
          exit={{ y: "-100%" }}
          transition={{ duration: reduce ? 0 : 0.18 }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export function SessionPlan({
  steps,
  running,
}: {
  steps: readonly SessionPlanStep[];
  running: boolean;
}) {
  const reduce = Boolean(useReducedMotion());
  const done = completedStepCount(steps);
  const complete = steps.length > 0 && done === steps.length;
  const [expanded, setExpanded] = useState(!complete);
  const list = useRef<HTMLUListElement>(null);
  const active = useRef<HTMLLIElement>(null);
  const manual = useRef(false);
  const current = steps.findIndex((step) => step.status === "in_progress");
  const visible = steps.length > 0;
  useLayoutEffect(() => {
    if (!visible) return;
    setExpanded(!complete);
    manual.current = false;
  }, [complete, visible]);
  const follow = useCallback(() => {
    const node = list.current;
    if (current < 0) return;
    const target = active.current;
    if (!expanded || !node || !target || manual.current || !running) return;
    const row = target.getBoundingClientRect();
    if (!row.height) return;
    const box = node.getBoundingClientRect();
    if (row.top < box.top || row.bottom > box.bottom)
      node.scrollTo({
        top:
          node.scrollTop +
          row.top -
          box.top -
          Math.max(0, Math.floor((box.height / row.height - 1) / 2) * row.height),
        behavior: reduce ? "instant" : "smooth",
      });
  }, [expanded, current, running, reduce]);
  useLayoutEffect(follow, [follow]);
  const pause = () => {
    manual.current = true;
  };
  const duration = reduce ? 0 : 0.2;
  const seen = new Map<string, number>();
  return (
    <AnimatePresence initial={false}>
      {visible && (
        <motion.section
          className="sessionPlan"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration }}
        >
          <hr className="sessionInfoDivider" />
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`任务进度 ${done}/${steps.length}`}
            onClick={() => {
              manual.current = false;
              setExpanded(!expanded);
            }}
          >
            任务进度
            <span className="sessionPlanNumbers" aria-hidden="true">
              <PlanCount value={done} reduce={reduce} />/
              <PlanCount value={steps.length} reduce={reduce} />
            </span>
            <motion.span animate={{ rotate: expanded ? 0 : -90 }} transition={{ duration }}>
              <Icon name="chevron-down" size="xs" />
            </motion.span>
          </button>
          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                className="sessionPlanBody"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration }}
              >
                <motion.ul
                  layoutScroll
                  ref={list}
                  aria-label="任务进度"
                  onWheel={pause}
                  onTouchMove={pause}
                  onPointerDown={pause}
                  onKeyDown={pause}
                >
                  <AnimatePresence initial={false}>
                    {steps.map(({ step, status, id }, index) => {
                      const occurrence = seen.get(step) ?? 0;
                      seen.set(step, occurrence + 1);
                      return (
                        <motion.li
                          ref={current === index ? active : undefined}
                          {...(current === index ? { onLayoutAnimationComplete: follow } : {})}
                          onAnimationComplete={follow}
                          layout={reduce ? false : "position"}
                          key={id ? `id:${id}` : `${occurrence}:${step}`}
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          transition={{ duration }}
                          data-status={status}
                        >
                          <span
                            role="img"
                            aria-label={
                              status === "in_progress" && !running
                                ? "已暂停"
                                : planStatusLabels[status]
                            }
                            className="sessionPlanMark"
                            data-running={running}
                          >
                            {status === "completed" && <Icon name="check" size="xs" />}
                          </span>
                          <div>
                            <span>{step}</span>
                          </div>
                        </motion.li>
                      );
                    })}
                  </AnimatePresence>
                </motion.ul>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
