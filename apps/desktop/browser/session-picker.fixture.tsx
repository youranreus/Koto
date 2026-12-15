import { DesignProvider } from "@koto/design";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionSearch, SessionSidebar } from "../src/session-picker.tsx";
import type { SessionItem } from "../src/session-search.ts";
import "../src/app.css";

const sessions: SessionItem[] = Array.from({ length: 11 }, (_, index) => ({
  machineId: "device",
  machine: "工作室",
  project: "文档",
  projectId: "repo",
  sessionId: String(index),
  tool: "Codex",
  path: "/git/worktree",
  updatedAt: new Date(1000000 - index * 1000).toISOString(),
  title: `方案 ${index}`,
  settled: index >= 9,
  online: index !== 2,
  attention: index === 0,
  ...(index === 0 ? { sourceMindSessionId: "main" } : {}),
}));
function Fixture() {
  const [open, onOpenChange] = useState(false);
  const [message, setMessage] = useState("");
  const [items, setItems] = useState(sessions);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(sessions[0]);
  useEffect(() => {
    Object.assign(window, {
      removeFirst: () => setItems(sessions.slice(1)),
      switchDevice: () => setSelected((current) => current && { ...current, machineId: "other" }),
      block: () => setBusy(true),
    });
  }, []);
  const props = {
    items,
    selected,
    busy,
    onSelect: (item: SessionItem) => setMessage(`打开 ${item.sessionId}`),
  };
  return (
    <DesignProvider>
      <button type="button" onClick={() => onOpenChange(true)}>
        搜索会话
      </button>
      <SessionSidebar
        assistantName="小美"
        onSource={(id) => setMessage(`回到 ${id}`)}
        {...props}
        onManage={(action, item) => setMessage(`${action} ${item.sessionId}`)}
      />
      <SessionSearch {...props} open={open} onOpenChange={onOpenChange} />
      <output>{message}</output>
    </DesignProvider>
  );
}
const root = document.querySelector("main");
if (root) createRoot(root).render(<Fixture />);
