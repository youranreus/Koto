import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { HubServices } from "@koto/client-core";
import { mindAvatarSchema, mindBindingStatusSchema } from "@koto/protocol";
import type { SettingsRequest, SettingsResult } from "./settings-access.ts";

async function petFile(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw Error();
    return await file.readFile();
  } finally {
    await file.close();
  }
}
export async function avatarSettings(
  input: Extract<SettingsRequest, { kind: "avatarGet" | "avatarRead" | "petList" | "petImport" }>,
  hub: HubServices | null | undefined,
): Promise<SettingsResult> {
  if (input.kind === "avatarGet" || input.kind === "avatarRead") {
    if (!hub?.connected) throw Error();
    const bindingId = input.bindingId;
    if (input.kind === "avatarRead") {
      const status = mindBindingStatusSchema.parse(
        await hub.request(
          "mind.binding.update",
          { bindingId, lastViewedReply: input.messageId },
          randomUUID(),
        ),
      );
      return { viewed: status.lastViewedReply === input.messageId };
    }
    const raw = (await hub.request("mind.avatar.get", { bindingId })) as {
      revision: string;
      appearance: unknown;
    };
    return { revision: raw.revision, appearance: mindAvatarSchema.parse(raw.appearance) };
  }
  const root = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "pets");
  const pets: { id: string; name: string }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const id = entry.name;
    if (
      !entry.isDirectory() ||
      !/^[\w-]+$/.test(id) ||
      (input.kind === "petImport" && input.id !== id)
    )
      continue;
    try {
      const metadata = JSON.parse((await petFile(join(root, id, "pet.json"), 65536)).toString());
      const path = metadata.spritesheetPath ?? "spritesheet.webp";
      if (basename(path) !== path || !/^.+\.(webp|png)$/i.test(path)) continue;
      if (input.kind === "petImport")
        return { sheet: new Uint8Array(await petFile(join(root, id, path), 20 * 1024 * 1024)) };
      pets.push({
        id,
        name: typeof metadata.displayName === "string" ? metadata.displayName.slice(0, 128) : id,
      });
    } catch {}
  }
  if (input.kind === "petImport") throw Error();
  return { pets };
}
