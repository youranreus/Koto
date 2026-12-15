import { randomUUID } from "node:crypto";
import type { HubServices } from "@koto/client-core";
import {
  type MindSettingsUpdateParams,
  mindSettingsGetResultSchema,
  mindSettingsUpdateParamsSchema,
  mindSettingsUpdateResultSchema,
} from "@koto/protocol";

import { validKeyTarget } from "./settings-access.ts";

export async function assistantSettings(
  hub: Pick<HubServices, "connected" | "request">,
  input?: MindSettingsUpdateParams,
) {
  if (!hub.connected) throw Error("offline");
  const patch = input && mindSettingsUpdateParamsSchema.strict().parse(input);
  if (patch && !validKeyTarget(patch)) throw Error("missing_provider");
  const { settings, sidecar } = patch
    ? {
        ...mindSettingsUpdateResultSchema.parse(
          await hub.request("mind.settings.update", patch, randomUUID()),
        ),
        sidecar: undefined,
      }
    : mindSettingsGetResultSchema.parse(
        await hub.request("mind.settings.get", { includeProviderKeys: true }),
      );
  if (!hub.connected) throw Error("offline");
  return {
    displayName: settings.displayName ?? "",
    provider: settings.provider,
    model: settings.model,
    reasoningEffort: settings.reasoningEffort ?? "",
    soulMarkdown: settings.soulMarkdown,
    status: sidecar?.status,
    configured: settings.apiKeyConfigured,
    providers: settings.providerKeys.map(({ provider, configured }) => ({ provider, configured })),
  };
}
