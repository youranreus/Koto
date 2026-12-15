import type { ProjectSettingsData } from "@koto/client-core";
import { DesignProvider } from "@koto/design";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { DesktopBridge, View } from "../src/access.ts";
import { HubSettings, ProjectSettings } from "../src/project-settings.tsx";
import "../src/app.css";

const data: ProjectSettingsData = {
  machine: {
    machineId: "local",
    epochId: "e",
    localCeiling: "read-only",
    mindMaxRuntimeMode: "auto",
    maxRuntimeMode: "auto",
    allowRemoteTerminal: false,
  },
  projects: [{ projectId: "p", name: "工作台", rootPath: "/repo", updatedAt: "now" }],
};
let fail = true;
function Example() {
  const [hub, showHub] = useState(false);
  const [paired, pair] = useState(true);
  const view: View = {
    connected: true,
    projects: [],
    harnesses: [],
    rows: [],
    detail: "idle",
    pending: false,
    revision: 1,
    targetKey: "k",
    machineId: "local",
    assistantName: "小李",
    hubStatus: paired ? "connected" : "unpaired",
    machines: [
      { machineId: "local", name: "本机", local: true, connected: true },
      { machineId: "remote", name: "另一台设备", local: false, connected: true },
    ],
  };
  const bridge = {
    projects: async (action) => {
      if (action.kind === "unpair") {
        pair(false);
        return;
      }
      if (action.kind === "edit") {
        if (fail) {
          fail = false;
          throw Error();
        }
        data.projects = data.projects.map((project) => ({
          ...project,
          worktreeSetupCommand: action.worktreeSetupCommand,
          allowMainWorkspaceDispatch: action.allowMainWorkspaceDispatch,
        }));
      }
      if (action.kind === "remove") data.projects = [];
      return structuredClone(data);
    },
  } as DesktopBridge;
  const Panel = hub ? HubSettings : ProjectSettings;
  return (
    <DesignProvider>
      <button type="button" onClick={() => showHub(true)}>
        显示多机
      </button>
      <Panel bridge={bridge} view={view} run={async () => view} busy={false} />
    </DesignProvider>
  );
}
const root = document.querySelector("main");
if (root) createRoot(root).render(<Example />);
