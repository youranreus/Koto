export const copyChannel = "koto:copy";
export const copyFailure = "复制失败，请重试。";

export async function copyText(text: string, html?: string): Promise<void> {
  if (window.koto?.copy) return window.koto.copy(text, html);
  if (html !== undefined) {
    return navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
  }
  await navigator.clipboard.writeText(text);
}

export function copyPathWithNotice(
  path: string,
  report: (message: string) => void,
  success = "已复制路径",
) {
  void copyText(path).then(
    () => report(success),
    () => report("无法复制路径。"),
  );
}
