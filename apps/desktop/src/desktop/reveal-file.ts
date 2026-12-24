import { type FileTarget, fileLocation } from "../file-access.ts";
import type { SystemBridge } from "../system-types.ts";

/** Reveal a local file or directory in Finder when the local session is active. */
export async function revealWorkspacePath(options: {
  system: SystemBridge["system"] | undefined;
  target: FileTarget | undefined;
  cwd: string;
  rawPath: string;
  remote?: boolean | undefined;
  connected?: boolean | undefined;
  onNotify: (message: string, tone?: "danger") => void;
}): Promise<void> {
  const { system, target, cwd, rawPath, remote, connected = true, onNotify } = options;
  if (!system || !target || remote || !connected) {
    onNotify(
      remote ? "远程会话暂不支持用 Finder 打开。" : "当前会话尚未就绪，暂无法用 Finder 打开。",
      "danger",
    );
    return;
  }
  const parsed = rawPath === "." ? { path: "." } : fileLocation(rawPath, cwd);
  if (!parsed) {
    onNotify("无法用 Finder 打开此路径，请确认路径有效。", "danger");
    return;
  }
  const cleanPath = parsed.path === "/" ? "/" : parsed.path.replace(/\/+$/, "") || ".";
  try {
    const result = await system({
      kind: "reveal",
      ...target,
      path: cleanPath,
    });
    if (result.message) {
      onNotify(result.message, "danger");
    } else {
      onNotify(`已在 Finder 中打开：${cleanPath}`);
    }
  } catch {
    onNotify("无法用 Finder 打开此文件，请确认文件存在且窗口处于活动状态。", "danger");
  }
}
