import { ClipboardItem, clipboard } from "electron";

// Only the attribute-free tags emitted by serializeTableToHtml are allowed.
export async function writeCopy(args: unknown[]) {
  const [text, html] = args;
  if (typeof text !== "string" || args.length > 2) throw Error("拒绝访问");
  if (args.length === 1) return clipboard.writeText(text);
  if (
    typeof html !== "string" ||
    !html.startsWith("<table>") ||
    !html.endsWith("</table>") ||
    /<(?!\/?(?:table|thead|tbody|tr|th|td)>)/.test(html)
  )
    throw Error("拒绝访问");
  await clipboard.write([new ClipboardItem({ "text/plain": text, "text/html": html })]);
}
