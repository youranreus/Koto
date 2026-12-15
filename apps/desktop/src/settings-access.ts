import type {
  HarnessConfigPatch,
  HarnessConfigRecord,
  MindSettingsUpdateParams,
} from "@koto/protocol";
import { mindKeyProvider } from "@koto/protocol";

export const editors = {
  system: "系统默认",
  vscode: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  xcode: "Xcode",
} as const;
export type Editor = keyof typeof editors;
export type SettingsRequest = { targetKey: string } & (
  | { kind: "update"; action: "check" | "local" }
  | { kind: "service"; action: import("./service-settings.ts").ServiceAction }
  | { kind: "editor"; editor: Editor }
  | { kind: "assistant" }
  | { kind: "updateAssistant"; patch: MindSettingsUpdateParams }
  | { kind: "tools" | "probe" }
  | { kind: "tool"; patch: HarnessConfigPatch }
);
export type AssistantPreferences = Awaited<
  ReturnType<typeof import("./settings-main.ts").assistantSettings>
>;
export type SettingsResult =
  | { update: { ok: boolean; message: string } }
  | { editor: Editor }
  | { service: import("./service-settings.ts").ServiceReport }
  | { assistant: AssistantPreferences }
  | { tools: HarnessConfigRecord[]; catalogStale?: boolean };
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
function tool(patch: HarnessConfigPatch) {
  return (
    fields(patch, [
      "harnessId",
      "enabled",
      "cliPath",
      "cliArgs",
      "defaultModel",
      "defaultThinkingLevel",
    ]) &&
    ["antigravity", "codex", "claude", "acp"].includes(patch.harnessId) &&
    Object.keys(patch).length > 1 &&
    Object.entries(patch).every(([key, v]) =>
      key === "enabled"
        ? typeof v === "boolean"
        : key === "cliArgs"
          ? Array.isArray(v) &&
            v.length <= 128 &&
            Array.from(v).every((arg) => text(arg) && !!arg.trim())
          : text(v),
    )
  );
}
export function validKeyTarget(patch: MindSettingsUpdateParams) {
  if (patch.apiKey === undefined) return patch.apiKeyProvider === undefined;
  return (
    typeof patch.apiKeyProvider === "string" &&
    !!mindKeyProvider(patch.apiKeyProvider) &&
    (patch.provider === undefined || patch.provider === patch.apiKeyProvider)
  );
}

function assistant(patch: MindSettingsUpdateParams) {
  return (
    fields(patch, [
      "displayName",
      "provider",
      "model",
      "reasoningEffort",
      "soulMarkdown",
      "apiKeyProvider",
      "apiKey",
    ]) &&
    validKeyTarget(patch) &&
    Object.entries(patch).every(([key, v]) => {
      if (key === "soulMarkdown")
        return typeof v === "string" && v.length <= 262144 && !v.includes("\0");
      if (!text(v)) return false;
      if (key === "reasoningEffort") return ["", "low", "medium", "high"].includes(v);
      if (key === "provider" || key === "apiKeyProvider" || key === "model") return !!v.trim();
      return true;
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
        if (count === 3 && (v.action === "check" || v.action === "local")) return v;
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
      case "tools":
      case "assistant":
      case "probe":
        if (count === 2) return v;
        break;
      case "tool":
        if (count === 3 && tool(v.patch)) return v;
        break;
      case "updateAssistant":
        if (count === 3 && assistant(v.patch)) return v;
        break;
    }
  }
  throw Error("拒绝访问");
}
export function settingsGesture(input: SettingsRequest) {
  if (
    input.kind === "assistant" ||
    input.kind === "tools" ||
    (input.kind === "service" && input.action === "inspect")
  )
    return;
  if (input.kind === "update") return JSON.stringify([input.targetKey, input.kind, input.action]);
  const action =
    input.kind === "service"
      ? input.action
      : input.kind === "tool"
        ? input.patch.harnessId
        : input.kind;
  return JSON.stringify([input.targetKey, action]);
}
