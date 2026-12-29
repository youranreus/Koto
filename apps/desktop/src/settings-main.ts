import { randomUUID } from "node:crypto";
import type { HubServices } from "@koto/client-core";
import { mindBindingPairResultSchema, mindBindingStatusSchema } from "@koto/protocol";
import type { SettingsRequest, SettingsResult } from "./settings-access.ts";

export async function assistantSettings(
  hub: Pick<HubServices, "connected" | "request">,
  input: Extract<
    SettingsRequest,
    { kind: "assistant" | "pairAssistant" | "updateAssistant" | "disconnectAssistant" }
  >,
  address?: string,
): Promise<SettingsResult> {
  if (!hub.connected) throw Error("offline");
  if (input.kind === "pairAssistant") {
    const origin = new URL(address ?? "").origin;
    if (!/^https?:\/\/[\w.\-:[\]]+$/.test(origin)) throw Error("invalid_url");
    const { code, expiresAt } = mindBindingPairResultSchema.parse(
      await hub.request("mind.binding.pair", {}, randomUUID()),
    );
    if (!/^[\w-]+$/.test(code)) throw Error("invalid_code");
    return { command: `koto-pa connect --hub ${origin} --code ${code}`, expiresAt };
  }
  const raw =
    input.kind === "updateAssistant"
      ? await hub.request(
          "mind.binding.update",
          "displayName" in input.patch
            ? { displayName: input.patch.displayName.trim() || "助理" }
            : input.patch,
          randomUUID(),
        )
      : input.kind === "disconnectAssistant"
        ? await hub.request("mind.binding.disconnect", { bindingId: input.bindingId }, randomUUID())
        : await hub.request("mind.binding.get", {});
  return { assistant: mindBindingStatusSchema.parse(raw) };
}
