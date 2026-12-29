import type { DesktopBridge, View } from "../access.ts";
import type { UsageSource } from "../design/subscription-usage.tsx";

export function sessionUsageSource(
  view: View,
  bridge: DesktopBridge,
  tool: View["harnesses"][number] | undefined,
  model: string | undefined,
  harnessId = view.strategy?.harnessId,
): UsageSource | undefined {
  const { targetKey, sessionId } = view;
  if (
    !sessionId ||
    !targetKey ||
    !bridge.subscriptionUsage ||
    !view.connected ||
    !tool ||
    tool.id !== harnessId ||
    tool.enabled === false ||
    tool.status === "not_authenticated" ||
    tool.status === "not_installed" ||
    tool.id === "acp"
  )
    return;
  return {
    scope: JSON.stringify([
      targetKey,
      view.machineId,
      tool.id,
      tool.account,
      tool.resolvedCliPath,
      tool.detectedHomeDir,
    ]),
    sessionId,
    model: model ?? "",
    revision: view.quotaRevision,
    running: !!view.turnActive,
    read: (force, cacheOnly = false) =>
      bridge.subscriptionUsage!({ targetKey, sessionId, force, cacheOnly }),
  };
}
