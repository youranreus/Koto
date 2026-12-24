import { RUNTIME_MODES, type RuntimeMode } from "@koto/protocol";

export const GROK_BUILD_CEILING_BLOCK_MESSAGE =
  "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build";

export const GROK_BUILD_MID_SESSION_LOCK_MESSAGE =
  "Grok Build 暂不支持中途切换执行权限，请交接或新建会话";

const CURSOR_DEFAULT_SUPPORTED_MODES: readonly RuntimeMode[] = ["auto", "full-access"];

export interface HarnessPermissionCapabilities {
  readonly harnessId?: string | undefined;
  readonly supportedRuntimeModes?: readonly RuntimeMode[] | undefined;
  readonly canSwitchRuntimeMode?: boolean | undefined;
}

export interface HarnessRuntimeModeResolution {
  readonly mode: RuntimeMode | undefined;
  readonly allowed: readonly RuntimeMode[];
  readonly blockedReason?: string | undefined;
}

export function supportedRuntimeModesForHarness(
  caps?: HarnessPermissionCapabilities,
): readonly RuntimeMode[] {
  if (caps?.supportedRuntimeModes && caps.supportedRuntimeModes.length > 0) {
    return RUNTIME_MODES.filter((mode) => caps.supportedRuntimeModes?.includes(mode));
  }
  if (caps?.harnessId === "cursor") {
    return CURSOR_DEFAULT_SUPPORTED_MODES;
  }
  return RUNTIME_MODES;
}

export function canSwitchRuntimeModeForHarness(caps?: HarnessPermissionCapabilities): boolean {
  if (caps?.canSwitchRuntimeMode !== undefined) {
    return caps.canSwitchRuntimeMode;
  }
  if (caps?.harnessId === "cursor") {
    return false;
  }
  return true;
}

export function allowedRuntimeModesForHarness(
  ceiling?: RuntimeMode,
  caps?: HarnessPermissionCapabilities,
): readonly RuntimeMode[] {
  const supported = supportedRuntimeModesForHarness(caps);
  if (!ceiling) return supported;
  const maxIdx = RUNTIME_MODES.indexOf(ceiling);
  if (maxIdx < 0) return supported;
  const permittedByCeiling = new Set(RUNTIME_MODES.slice(0, maxIdx + 1));
  return supported.filter((mode) => permittedByCeiling.has(mode));
}

export function resolveRuntimeModeForHarness(
  preferred: RuntimeMode | undefined,
  ceiling?: RuntimeMode,
  caps?: HarnessPermissionCapabilities,
): HarnessRuntimeModeResolution {
  const allowed = allowedRuntimeModesForHarness(ceiling, caps);
  if (allowed.length === 0) {
    return {
      mode: undefined,
      allowed: [],
      blockedReason: GROK_BUILD_CEILING_BLOCK_MESSAGE,
    };
  }
  if (preferred && allowed.includes(preferred)) {
    return { mode: preferred, allowed };
  }
  if (preferred) {
    const preferredIdx = RUNTIME_MODES.indexOf(preferred);
    const lowestAllowed = allowed[0];
    const lowestAllowedIdx = lowestAllowed ? RUNTIME_MODES.indexOf(lowestAllowed) : -1;
    if (preferredIdx >= 0 && lowestAllowedIdx >= 0 && preferredIdx < lowestAllowedIdx) {
      return { mode: lowestAllowed, allowed };
    }
    return { mode: allowed.at(-1), allowed };
  }
  return { mode: allowed[0], allowed };
}
