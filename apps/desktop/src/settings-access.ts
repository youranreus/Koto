import type {
  HarnessAuthCancelResult,
  HarnessAuthLogoutResult,
  HarnessAuthPollResult,
  HarnessAuthStartResult,
  HarnessConfigPatch,
  HarnessConfigRecord,
  HarnessId,
  MindAvatar,
  MindBindingStatus,
} from "@koto/protocol";
import { HARNESS_IDS, mindBindingUpdateParamsSchema } from "@koto/protocol";

import { type UpdateCommand, updateCommands } from "./update-feed.ts";
export const editors = {
  system: "系统默认",
  vscode: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  xcode: "Xcode",
} as const;
export type Editor = keyof typeof editors;
export type HarnessAuthSettingsRequest = { targetKey: string; kind: "harnessAuth" } & (
  | { action: "start"; harnessId: HarnessId }
  | { action: "poll"; harnessId: HarnessId; loginId: string }
  | { action: "cancel"; harnessId: HarnessId; loginId?: string }
  | { action: "logout"; harnessId: HarnessId }
);

export type SettingsRequest =
  | ({ targetKey: string } & (
      | { kind: "update"; action: UpdateCommand; version?: string }
      | { kind: "service"; action: import("./service-settings.ts").ServiceAction }
      | { kind: "editor"; editor: Editor }
      | { kind: "avatarGet"; bindingId: string }
      | { kind: "avatarRead"; bindingId: string; messageId: string }
      | { kind: "petList" }
      | { kind: "petImport"; id: string }
      | { kind: "assistant" | "pairAssistant" }
      | { kind: "disconnectAssistant"; bindingId: string }
      | {
          kind: "updateAssistant";
          patch:
            | { displayName: string }
            | { bindingId: string; avatar: string | null; appearance?: MindAvatar }
            | { bindingId: string; trustedChannels: boolean }
            | { bindingId: string; machineId: string; enabled: boolean };
        }
      | { kind: "pickToolPath"; field: "cliPath" | "homeDir" }
      | { kind: "tools" | "probe" }
      | { kind: "tool"; patch: HarnessConfigPatch }
    ))
  | HarnessAuthSettingsRequest;
export type AssistantPreferences = MindBindingStatus;
export type SettingsResult =
  | { pickedPath: string | null }
  | { update: { ok: boolean; message: string; cancelled?: boolean } }
  | { editor: Editor }
  | { service: import("./service-settings.ts").ServiceReport }
  | { assistant: AssistantPreferences }
  | { appearance: MindAvatar; revision: string }
  | { pets: { id: string; name: string }[] }
  | { sheet: Uint8Array }
  | { viewed: boolean }
  | { command: string; expiresAt: string }
  | { tools: HarnessConfigRecord[]; catalogStale?: boolean }
  | {
      authStart: HarnessAuthStartResult & {
        browserOpened?: boolean | undefined;
        browserWarning?: string | undefined;
      };
    }
  | { authPoll: HarnessAuthPollResult }
  | { authCancel: HarnessAuthCancelResult }
  | { authLogout: HarnessAuthLogoutResult };
export const settingsChannel = "desktop:settings";
function text(value: unknown, limit = 8192): value is string {
  return typeof value === "string" && value.length <= limit && !/[\p{Cc}]/u.test(value);
}
function fields(value: unknown, allowed: string[]) {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => allowed.includes(key))
  );
}
const envKeyPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

function envRecord(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 128) return false;
  return entries.every(
    ([key, val]) =>
      key.length > 0 && key.length <= 256 && envKeyPattern.test(key) && text(val, 8192),
  );
}

function customModelList(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 128) return false;
  return value.every((entry) => {
    if (!fields(entry, ["id", "name"])) return false;
    const rec = entry as { id?: unknown; name?: unknown };
    if (!text(rec.id, 256) || !rec.id.trim()) return false;
    if (rec.name !== undefined && (!text(rec.name, 256) || !rec.name.trim())) return false;
    return true;
  });
}

function tool(patch: HarnessConfigPatch) {
  return (
    fields(patch, [
      "harnessId",
      "enabled",
      "displayName",
      "cliPath",
      "cliArgs",
      "homeDir",
      "env",
      "defaultModel",
      "defaultThinkingLevel",
      "hiddenModels",
      "customModels",
    ]) &&
    (HARNESS_IDS as readonly string[]).includes(patch.harnessId) &&
    Object.keys(patch).length > 1 &&
    Object.entries(patch).every(([key, v]) => {
      if (key === "enabled") return typeof v === "boolean";
      if (key === "cliArgs")
        return (
          Array.isArray(v) &&
          v.length <= 128 &&
          (v as readonly unknown[]).every((arg) => text(arg) && !!arg.trim())
        );
      if (key === "env") return envRecord(v);
      if (key === "hiddenModels")
        return (
          Array.isArray(v) &&
          v.length <= 512 &&
          (v as readonly unknown[]).every((id) => text(id, 256) && !!id.trim())
        );
      if (key === "customModels") return customModelList(v);
      if (key === "displayName") return text(v, 128);
      if (key === "homeDir") return text(v, 4096);
      return text(v);
    })
  );
}
export function parseSettings(args: unknown[]): SettingsRequest {
  const v = args[0] as SettingsRequest;
  if (
    args.length === 1 &&
    v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    text(v.targetKey) &&
    v.targetKey.trim()
  ) {
    const count = Object.keys(v).length;
    switch (v.kind) {
      case "editor":
        if (count === 3 && typeof v.editor === "string" && Object.hasOwn(editors, v.editor))
          return v;
        break;
      case "update":
        if (!updateCommands.includes(v.action)) break;
        if (["install", "download", "resume", "skip"].includes(v.action)) {
          if (
            count === 4 &&
            typeof v.version === "string" &&
            /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(v.version)
          )
            return v;
        } else if (count === 3) return v;
        break;
      case "service":
        if (
          count === 3 &&
          ["inspect", "installLink", "removeLink", "disable", "reset", "cancelDrain"].includes(
            v.action,
          )
        )
          return v;
        break;
      case "pickToolPath":
        if (count === 3 && (v.field === "cliPath" || v.field === "homeDir")) return v;
        break;
      case "tools":
      case "pairAssistant":
      case "assistant":
      case "probe":
        if (count === 2) return v;
        break;
      case "tool":
        if (count === 3 && tool(v.patch)) return v;
        break;
      case "petList":
        if (count === 2) return v;
        break;
      case "petImport":
        if (count === 3 && text(v.id, 128) && /^[a-zA-Z0-9_-]+$/.test(v.id)) return v;
        break;
      case "avatarRead":
        if (count === 4 && text(v.bindingId, 128) && text(v.messageId, 128)) return v;
        break;
      case "avatarGet":
      case "disconnectAssistant":
        if (count === 3 && text(v.bindingId, 256) && v.bindingId.trim()) return v;
        break;
      case "updateAssistant":
        if (count !== 3 || !v.patch || typeof v.patch !== "object") break;
        if ("displayName" in v.patch) {
          if (fields(v.patch, ["displayName"]) && text(v.patch.displayName, 128)) return v;
        } else if (text(v.patch.bindingId, 128) && v.patch.bindingId.trim()) {
          if ("avatar" in v.patch) {
            if (
              fields(v.patch, ["bindingId", "avatar", "appearance"]) &&
              v.patch.avatar !== undefined &&
              mindBindingUpdateParamsSchema.safeParse(v.patch).success
            )
              return v;
          } else if ("trustedChannels" in v.patch) {
            if (
              fields(v.patch, ["bindingId", "trustedChannels"]) &&
              typeof v.patch.trustedChannels === "boolean"
            )
              return v;
          } else if (
            fields(v.patch, ["bindingId", "machineId", "enabled"]) &&
            text(v.patch.machineId, 128) &&
            v.patch.machineId.trim() &&
            typeof v.patch.enabled === "boolean"
          )
            return v;
        }
        break;
      case "harnessAuth": {
        const harnessValid =
          typeof v.harnessId === "string" &&
          (HARNESS_IDS as readonly string[]).includes(v.harnessId);
        if (!harnessValid) break;
        if ((v.action === "start" || v.action === "logout") && count === 4) return v;
        if (v.action === "poll" && count === 5 && text(v.loginId, 256) && v.loginId.trim()) {
          return v;
        }
        if (
          v.action === "cancel" &&
          (count === 4 || (count === 5 && text(v.loginId, 256) && v.loginId.trim()))
        ) {
          return v;
        }
        break;
      }
    }
  }
  throw Error("拒绝访问");
}
export function settingsGesture(input: SettingsRequest) {
  if (
    (input.kind === "update" && input.action === "background") ||
    input.kind === "avatarGet" ||
    input.kind === "avatarRead" ||
    input.kind === "assistant" ||
    input.kind === "tools" ||
    (input.kind === "service" && input.action === "inspect") ||
    (input.kind === "harnessAuth" && input.action === "poll")
  )
    return;
  if (input.kind === "petImport") return JSON.stringify([input.targetKey, input.kind, input.id]);
  if (input.kind === "harnessAuth")
    return JSON.stringify([input.targetKey, input.kind, input.action, input.harnessId]);
  if (input.kind === "pickToolPath")
    return JSON.stringify([input.targetKey, input.kind, input.field]);
  if (input.kind === "update")
    return JSON.stringify([
      input.targetKey,
      input.kind,
      input.action,
      ...(input.version ? [input.version] : []),
    ]);
  if (input.kind === "updateAssistant" && "bindingId" in input.patch)
    return JSON.stringify([input.targetKey, input.kind, input.patch]);
  const action =
    input.kind === "service"
      ? input.action
      : input.kind === "tool"
        ? input.patch.harnessId
        : input.kind;
  return JSON.stringify([input.targetKey, action]);
}
