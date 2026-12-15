import type { DispatchAction, DispatchView } from "@koto/client-core";
import { DesignProvider } from "@koto/design";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { DispatchPanel, HandoffPanel } from "../src/dispatch-panel.tsx";
import "../src/app.css";

const view: DispatchView = {
  token: "route",
  connected: true,
  globalLocked: false,
  notice: "",
  pending: [],
  machines: [{ machineId: "m", name: "工作室", online: true, locked: false }],
  proposals: [
    {
      proposalId: "p",
      sourceMindSessionId: "primary",
      status: "pending",
      action: "create_coding_session",
      title: "修复",
      workspace: "main",
      dirty: false,
      branch: "main",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      requestedRuntimeMode: "auto",
      mindMaxRuntimeMode: "approval-required",
      prompt: "草稿",
      targetMachineId: "m",
      targetProjectId: "repo",
      targetProjectName: "工作台",
      targetMachineName: "工作室",
      targetHarnessId: "codex",
      targetSessionId: undefined,
      dispatchedSessionId: undefined,
    },
  ],
  links: [],
  preview: {
    title: "原会话",
    machineId: "m",
    projectId: "repo",
    sessionId: "s",
    previewId: "preview",
    branch: "main",
    changedFilesCount: 2,
    unpushedCommitCount: 1,
    sessionSeq: 1,
    hasUncommittedChanges: true,
    hasUnpushedCommits: true,
    verified: true,
    targets: [{ machineId: "m", name: "工作台", projectId: "repo", path: "/repo" }],
  },
};
function App() {
  const [result, setResult] = useState("");
  const [locked, lock] = useState(false);
  const [prepared, review] = useState<DispatchView["prepared"]>();
  const props = {
    targetKey: "target",
    view: {
      ...view,
      globalLocked: locked,
      prepared,
      options: {
        machineId: "m",
        projectId: "repo",
        git: true,
        path: "/repo",
        branches: ["main"],
        worktrees: [{ id: "w", branch: "feature", path: "/feature" }],
      },
    },
    run: async (action: DispatchAction) => {
      if (action.kind === "prepare")
        review({ confirmationId: "confirmed", action, renderedPrompt: "完整简报示例" });
      setResult(JSON.stringify(action));
    },
    onSession: () => {},
  };
  return (
    <DesignProvider>
      <button type="button" onClick={() => lock(true)}>
        模拟锁定
      </button>
      <DispatchPanel {...props} assistantName="小李" />
      <HandoffPanel {...props} machineId="m" sessionId="s" />
      <output>{result}</output>
    </DesignProvider>
  );
}
const root = document.querySelector("main");
if (root) createRoot(root).render(<App />);
