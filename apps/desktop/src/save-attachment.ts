import { writeFile } from "node:fs/promises";
import { type BrowserWindow, dialog } from "electron";
import { StatusDenied } from "./access.ts";

export async function saveAttachment(
  owner: BrowserWindow,
  name: string,
  data: Buffer,
  current: () => boolean,
) {
  const pid = owner.webContents.getOSProcessId();
  const filename = name.replace(/[\\/:\p{Cc}]/gu, "_").replace(/^\.+/, "") || "附件";
  const { canceled, filePath } = await dialog.showSaveDialog(owner, {
    title: "保存附件",
    defaultPath: filename,
  });
  if (canceled || !filePath) return false;
  if (owner.isDestroyed() || !current() || pid !== owner.webContents.getOSProcessId())
    throw new StatusDenied();
  await writeFile(filePath, data);
  return true;
}
