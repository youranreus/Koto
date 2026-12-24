import { describe, expect, it } from "vitest";
import {
  displayNameForTool,
  HARNESS_ORDER,
  harnessIdForTool,
  toolForHarnessId,
} from "./design/harness-meta.tsx";
import {
  allowedRuntimeModesForHarness,
  canSwitchRuntimeModeForHarness,
  GROK_BUILD_CEILING_BLOCK_MESSAGE,
  GROK_BUILD_MID_SESSION_LOCK_MESSAGE,
  resolveRuntimeModeForHarness,
  supportedRuntimeModesForHarness,
} from "./harness-permissions.ts";

describe("Grok Build brand metadata", () => {
  it("registers cursor as a first-class Grok Build harness alongside codex, claude, and antigravity", () => {
    expect(HARNESS_ORDER).toContain("cursor");
    expect(toolForHarnessId("cursor")).toBe("Grok Build");
    expect(harnessIdForTool("cursor")).toBe("cursor");
    expect(harnessIdForTool("Grok Build")).toBe("cursor");
    expect(displayNameForTool("cursor")).toBe("Grok Build");
    expect(displayNameForTool("Grok Build")).toBe("Grok Build");
  });
});

describe("Grok Build permission pruning, default convergence, ceiling block, and mid-session lock", () => {
  const cursorCaps = {
    harnessId: "cursor",
    supportedRuntimeModes: ["auto", "full-access"] as const,
    canSwitchRuntimeMode: false,
  };

  it("prunes approval-required and auto-accept-edits for cursor", () => {
    expect(supportedRuntimeModesForHarness(cursorCaps)).toEqual(["auto", "full-access"]);
    expect(allowedRuntimeModesForHarness("full-access", cursorCaps)).toEqual([
      "auto",
      "full-access",
    ]);
    expect(allowedRuntimeModesForHarness("auto", cursorCaps)).toEqual(["auto"]);
    expect(allowedRuntimeModesForHarness("auto-accept-edits", cursorCaps)).toEqual([]);
    expect(allowedRuntimeModesForHarness("approval-required", cursorCaps)).toEqual([]);
  });

  it("converges unsupported draft/handoff modes to auto when ceiling allows auto", () => {
    expect(resolveRuntimeModeForHarness("approval-required", "full-access", cursorCaps)).toEqual({
      mode: "auto",
      allowed: ["auto", "full-access"],
    });
    expect(resolveRuntimeModeForHarness("auto-accept-edits", "auto", cursorCaps)).toEqual({
      mode: "auto",
      allowed: ["auto"],
    });
    expect(resolveRuntimeModeForHarness(undefined, "full-access", cursorCaps)).toEqual({
      mode: "auto",
      allowed: ["auto", "full-access"],
    });
    expect(resolveRuntimeModeForHarness("full-access", "full-access", cursorCaps)).toEqual({
      mode: "full-access",
      allowed: ["auto", "full-access"],
    });
    expect(resolveRuntimeModeForHarness("full-access", "auto", cursorCaps)).toEqual({
      mode: "auto",
      allowed: ["auto"],
    });
  });

  it("blocks cursor when effective ceiling is below auto", () => {
    expect(
      resolveRuntimeModeForHarness("approval-required", "approval-required", cursorCaps),
    ).toEqual({
      mode: undefined,
      allowed: [],
      blockedReason: GROK_BUILD_CEILING_BLOCK_MESSAGE,
    });
    expect(
      resolveRuntimeModeForHarness("auto-accept-edits", "auto-accept-edits", cursorCaps),
    ).toEqual({
      mode: undefined,
      allowed: [],
      blockedReason: GROK_BUILD_CEILING_BLOCK_MESSAGE,
    });
  });

  it("locks mid-session runtime mode switching for cursor while allowing it for codex", () => {
    expect(canSwitchRuntimeModeForHarness(cursorCaps)).toBe(false);
    expect(canSwitchRuntimeModeForHarness({ harnessId: "cursor" })).toBe(false);
    expect(canSwitchRuntimeModeForHarness({ harnessId: "codex" })).toBe(true);
    expect(GROK_BUILD_MID_SESSION_LOCK_MESSAGE).toBe(
      "Grok Build 暂不支持中途切换执行权限，请交接或新建会话",
    );
  });
});
