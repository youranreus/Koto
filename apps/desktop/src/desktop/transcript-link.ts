import type { DesktopBridge } from "../access.ts";
import { copyFailure, copyText } from "../clipboard.ts";

// Main validates the active target and handles browser choice and loopback checks.
export async function openTranscriptLink(
  bridge: DesktopBridge | undefined,
  targetKey: string | undefined,
  href: string,
  options?: { assistant?: boolean },
): Promise<string> {
  const target = href.trim();
  if (!target || /\p{Cc}/u.test(target)) return "链接不可用";
  const web = /^https?:\/\//i.test(target);
  if (web && bridge?.system && targetKey) {
    try {
      const result = await bridge.system({
        kind: "web",
        url: target,
        targetKey,
        ...(options?.assistant ? { assistant: true } : {}),
      });
      return result.message ?? "";
    } catch {
      return "无法打开链接，请检查连接后重试。";
    }
  }
  if (!web && /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^file:/i.test(target)) return "不支持此链接";
  try {
    await copyText(web ? target : target.replace(/^file:(?:\/\/)?/i, ""));
    return web ? "已复制链接" : "已复制路径";
  } catch {
    return copyFailure;
  }
}
