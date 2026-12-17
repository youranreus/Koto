import type { DesktopBridge } from "../../src/access.ts";

// Main validates the active target and handles browser choice and loopback checks.
export async function openTranscriptLink(
  bridge: DesktopBridge | undefined,
  targetKey: string | undefined,
  href: string,
): Promise<string> {
  const target = href.trim();
  if (!target || /\p{Cc}/u.test(target)) return "链接不可用";
  const web = /^https?:\/\//i.test(target);
  if (web && bridge?.system && targetKey) {
    try {
      const result = await bridge.system({ kind: "web", url: target, targetKey });
      return result.message ?? "";
    } catch {
      return "无法打开链接，请检查连接后重试。";
    }
  }
  if (!web && /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^file:/i.test(target)) return "不支持此链接";
  try {
    await navigator.clipboard.writeText(web ? target : target.replace(/^file:(?:\/\/)?/i, ""));
    return web ? "已复制链接" : "已复制路径";
  } catch {
    return "复制失败，请检查剪贴板权限。";
  }
}
