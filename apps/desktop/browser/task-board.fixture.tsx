import type { TaskItem, TaskView } from "@koto/client-core";
import { DesignProvider } from "@koto/design";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TaskBoard } from "../src/task-board.tsx";
import "../src/app.css";

const tasks: TaskItem[] = (["todo", "in_progress", "review", "done", "cancelled"] as const).map(
  (status, i) => ({
    taskId: String(i),
    title: `事项 ${i}`,
    description: "说明",
    uri: `koto://kanban/${i}`,
    labels: ["文档"],
    updatedAt: new Date(0).toISOString(),
    status,
    priority: "normal",
    comments: [],
  }),
);
function Fixture() {
  const [view, setView] = useState<TaskView>({
    scope: "origin",
    connected: true,
    stale: false,
    busy: false,
    tasks,
  });
  const [result, setResult] = useState("");
  const [uri, setUri] = useState("");
  return (
    <DesignProvider>
      <TaskBoard
        view={view}
        run={async (action) => {
          if (action.kind === "create" && action.title === "失败") throw Error("internal_failure");
          setResult(JSON.stringify(action));
        }}
        assistantName="小树"
        focusUri={uri}
        onAssistant={() => setResult((prev) => `${prev} 已转入`)}
      />
      <output>{result}</output>
      <button type="button" onClick={() => setUri("koto://kanban/unknown")}>
        过期来源
      </button>
      <button type="button" onClick={() => setUri("koto://kanban/4")}>
        取消来源
      </button>
      <button type="button" onClick={() => setView({ ...view, connected: false })}>
        断开
      </button>
    </DesignProvider>
  );
}
const root = document.querySelector("main");
if (root) createRoot(root).render(<Fixture />);
