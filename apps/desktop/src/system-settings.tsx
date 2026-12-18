import { useState } from "react";
import type { DesktopBridge, Intent, View } from "./access.ts";
import { Settings } from "./settings.tsx";
import { useWorkspaceCommands } from "./workspace-commands.ts";

export function SystemSettings({
  bridge,
  view,
  busy,
  receive,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  receive: (next: View) => void;
}) {
  const [pending, setPending] = useState(false);
  async function run(intent: Intent) {
    if (!view.targetKey || pending) return;
    setPending(true);
    try {
      const next = await bridge.local({ ...intent, targetKey: intent.targetKey ?? view.targetKey });
      receive(next);
      return next;
    } catch {
      commands.report("操作未完成，请检查设备连接后重试。");
    } finally {
      setPending(false);
    }
  }
  const commands = useWorkspaceCommands(bridge, view, busy || pending, run, true);
  return (
    <>
      {commands.settings && bridge.settings && (
        <Settings
          bridge={bridge}
          run={run}
          view={view}
          busy={busy || pending}
          commands={commands}
        />
      )}
      {commands.message && (
        <div role="alert" className="warning">
          {commands.message}
          <button type="button" onClick={commands.dismiss}>
            知道了
          </button>
        </div>
      )}
    </>
  );
}
