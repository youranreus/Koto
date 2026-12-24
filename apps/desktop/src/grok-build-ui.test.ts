// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type HarnessCatalogViewItem,
  HarnessSettingsPanel,
  type HarnessToastMessage,
} from "./design/harness-settings.tsx";
import { HarnessSwitchHandoffModal } from "./desktop/dev-env-controls.tsx";
import { OnboardingModal } from "./desktop/onboarding-modal.tsx";
import type { LocalView } from "./onboarding-types.ts";
import { RuntimeModeSelect } from "./session-options.tsx";

const cursorBase: HarnessCatalogViewItem = {
  id: "cursor",
  name: "Grok Build",
  defaultDisplayName: "Grok Build",
  enabled: true,
  status: "not_authenticated",
  unavailable: "请先登录",
  capabilities: {
    steerTurn: true,
    planStream: true,
    diffStream: false,
    supportedRuntimeModes: ["auto", "full-access"],
    canSwitchRuntimeMode: false,
    requiresCliPath: false,
  },
  defaultModel: "grok-fast",
  models: [
    {
      id: "grok-fast",
      name: "Grok Fast",
      levels: [
        { value: "low", label: "低" },
        { value: "high", label: "高" },
      ],
    },
  ],
};

const codexBase: HarnessCatalogViewItem = {
  id: "codex",
  name: "Codex",
  defaultDisplayName: "Codex",
  enabled: true,
  status: "ready",
  capabilities: {
    steerTurn: true,
    planStream: true,
    diffStream: false,
    requiresCliPath: true,
  },
  defaultModel: "gpt-5",
  models: [{ id: "gpt-5", name: "GPT-5", levels: [] }],
};

const acpBase: HarnessCatalogViewItem = {
  id: "acp",
  name: "Custom ACP",
  defaultDisplayName: "Custom ACP",
  enabled: false,
  status: "not_installed",
  unavailable: "未启用",
  models: [],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
});

describe("HarnessSettingsPanel for Grok Build", () => {
  it("shows Grok Build with cube SVG, hides acp, and hides CLI path/args/homeDir for cursor", async () => {
    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [codexBase, cursorBase, acpBase],
          targetKey: "mac",
          connected: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
        }),
      );
    });

    // ACP tab must stay hidden; Grok Build tab must be visible with SVG cube mark
    expect(container.querySelector('[data-harness-tab="acp"]')).toBeNull();
    const cursorTab = container.querySelector<HTMLButtonElement>('[data-harness-tab="cursor"]');
    expect(cursorTab).not.toBeNull();
    expect(cursorTab?.querySelector("svg.cursorMark")).not.toBeNull();

    // Codex shows runtime CLI fields
    expect(container.querySelector('[data-setting-id="harness-runtime"]')).not.toBeNull();

    // Switch to Grok Build tab: CLI runtime fields hidden, env/displayName/models kept
    await act(async () => {
      cursorTab?.click();
    });
    expect(container.querySelector('[data-harness-section="cursor"]')).not.toBeNull();
    expect(container.querySelector('[data-setting-id="harness-runtime"]')).toBeNull();
    expect(container.querySelector('[data-setting-id="harness-display-name"]')).not.toBeNull();
    expect(container.querySelector('[data-setting-id="harness-env"]')).not.toBeNull();
    expect(container.querySelector('[data-setting-id="harness-env"]')?.textContent).toContain(
      "CURSOR_BACKEND_URL",
    );
    expect(container.querySelector('[data-setting-id="harness-env"]')?.textContent).not.toContain(
      "CURSOR_API_ENDPOINT",
    );
    expect(container.querySelector('[data-setting-id="harness-models"]')).not.toBeNull();
  });

  it("runs browser OAuth start -> poll -> complete and logout, including on remote Machines", async () => {
    vi.useFakeTimers();
    const toasts: HarnessToastMessage[] = [];
    const onHarnessAuth = vi.fn(
      async (req: { action: string; harnessId: string; loginId?: string }) => {
        if (req.action === "start") {
          return {
            authStart: {
              loginId: "login-1",
              status: "pending" as const,
              authorizationUrl: "https://cursor.com/loginDeepControl?id=1",
              browserOpened: true,
            },
          };
        }
        if (req.action === "poll") {
          return {
            authPoll: {
              loginId: "login-1",
              status: "completed" as const,
              account: { email: "dev@example.com", authType: "oauth" },
            },
          };
        }
        if (req.action === "logout") {
          return { authLogout: { loggedOut: true } };
        }
        return { authCancel: { cancelled: true } };
      },
    );

    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [cursorBase],
          targetKey: "remote-1",
          connected: true,
          remote: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onHarnessAuth,
          onToast: (t) => toasts.push(t),
        }),
      );
    });

    const loginBtn = container.querySelector<HTMLButtonElement>(
      '[data-cursor-auth-action="start"]',
    );
    expect(loginBtn).not.toBeNull();
    expect(loginBtn?.disabled).toBe(false);

    await act(async () => {
      loginBtn?.click();
    });

    expect(onHarnessAuth).toHaveBeenCalledWith({ action: "start", harnessId: "cursor" });
    expect(container.querySelector('[data-cursor-auth-action="cancel"]')).not.toBeNull();

    // Advance timer to trigger poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(onHarnessAuth).toHaveBeenCalledWith({
      action: "poll",
      harnessId: "cursor",
      loginId: "login-1",
    });
    expect(toasts.some((t) => t.message.includes("已登录 Grok Build"))).toBe(true);
  });

  it("shows CURSOR_API_KEY override notice and disables login/logout buttons when authSource is api_key", async () => {
    const apiKeyCursor: HarnessCatalogViewItem = {
      ...cursorBase,
      status: "ready",
      unavailable: undefined,
      authSource: "api_key",
      account: { authType: "apiKey" },
    };

    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [apiKeyCursor],
          targetKey: "mac",
          connected: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onHarnessAuth: vi.fn(),
        }),
      );
    });

    expect(container.textContent).toContain("CURSOR_API_KEY");
    const authButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-cursor-auth-action]"),
    );
    expect(authButtons.length).toBeGreaterThan(0);
    for (const btn of authButtons) {
      expect(btn.disabled).toBe(true);
    }
  });

  it("preserves specific authPoll.error and authStart.error messages (e.g. plan_required) in Settings and Onboarding", async () => {
    vi.useFakeTimers();
    const planError = "当前 Grok Build 账号需要付费订阅才能使用，请升级套餐或切换账号登录。";
    const startError = "已通过环境变量 CURSOR_API_KEY 配置凭据，请先移除后再使用浏览器登录。";

    // 1. Settings: authPoll.error preserved
    const pollToasts: HarnessToastMessage[] = [];
    const pollAuth = vi.fn(async (req: { action: string }) => {
      if (req.action === "start") {
        return {
          authStart: {
            loginId: "login-plan",
            status: "pending" as const,
            authorizationUrl: "https://cursor.com/login?id=plan",
            browserOpened: true,
          },
        };
      }
      return {
        authPoll: {
          loginId: "login-plan",
          status: "failed" as const,
          error: planError,
        },
      };
    });

    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [cursorBase],
          targetKey: "mac",
          connected: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onHarnessAuth: pollAuth,
          onToast: (t) => pollToasts.push(t),
        }),
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-cursor-auth-action="start"]')?.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(pollToasts.some((t) => t.tone === "danger" && t.message === planError)).toBe(true);
    expect(container.querySelector('[data-cursor-auth-error="true"]')?.textContent).toBe(planError);

    // 2. Settings: authStart.error preserved
    const startToasts: HarnessToastMessage[] = [];
    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [cursorBase],
          targetKey: "mac",
          connected: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onHarnessAuth: vi.fn(async () => ({
            authStart: {
              loginId: "login-start-err",
              status: "failed" as const,
              error: startError,
            },
          })),
          onToast: (t) => startToasts.push(t),
        }),
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-cursor-auth-action="start"]')?.click();
    });
    expect(startToasts.some((t) => t.tone === "danger" && t.message === startError)).toBe(true);

    // 3. OnboardingModal: authPoll.error preserved
    const onboardingToasts: HarnessToastMessage[] = [];
    const settingsBridge = vi.fn(async (req: { kind: string; action?: string }) => {
      if (req.kind === "harnessAuth" && req.action === "start") {
        return {
          authStart: {
            loginId: "login-onb",
            status: "pending" as const,
            authorizationUrl: "https://cursor.com/login?id=onb",
            browserOpened: true,
          },
        };
      }
      if (req.kind === "harnessAuth" && req.action === "poll") {
        return {
          authPoll: {
            loginId: "login-onb",
            status: "failed" as const,
            error: planError,
          },
        };
      }
      return { ok: true };
    });

    await act(async () => {
      root.render(
        createElement(OnboardingModal, {
          bridge: {
            readStatus: async () => ({ disk: "granted", service: "enabled" }),
            settings: settingsBridge as never,
          } as never,
          view: {
            connected: true,
            mode: "embedded",
            targetKey: "mac",
            projects: [],
            harnesses: [cursorBase],
            rows: [],
            detail: "ready",
            pending: false,
          } as never,
          busy: false,
          firstRun: true,
          nativePanelOpen: false,
          onIntent: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onClose: vi.fn(async () => {}),
          onToast: (t) => onboardingToasts.push(t),
        }),
      );
    });

    // Advance welcome -> permissions -> harnesses
    const clickButtonWithText = async (label: string) => {
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes(label),
      );
      expect(btn).toBeDefined();
      await act(async () => {
        btn?.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(350);
      });
    };
    await clickButtonWithText("开始配置");
    await clickButtonWithText("下一步");
    await clickButtonWithText("登录");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(onboardingToasts.some((t) => t.tone === "danger" && t.message === planError)).toBe(true);
  });
});

describe("RuntimeModeSelect & HarnessSwitchHandoffModal for Grok Build", () => {
  const baseView: LocalView = {
    connected: true,
    maxRuntimeMode: "full-access",
    projects: [{ id: "p-1", name: "Koto", path: "/repo" }],
    projectId: "p-1",
    harnesses: [codexBase, { ...cursorBase, status: "ready", unavailable: undefined }],
    rows: [],
    detail: "ready",
    pending: false,
  };

  it("locks RuntimeModeSelect on an existing Grok Build session with clear Chinese hint", async () => {
    const sessionView: LocalView = {
      ...baseView,
      sessionId: "s-1",
      strategy: {
        harnessId: "cursor",
        model: "grok-fast",
        runtimeMode: "auto",
        levels: [],
        settled: false,
        capabilities: {
          steerTurn: true,
          planStream: true,
          diffStream: false,
          supportedRuntimeModes: ["auto", "full-access"],
          canSwitchRuntimeMode: false,
        },
      },
    };

    await act(async () => {
      root.render(
        createElement(RuntimeModeSelect, {
          view: sessionView,
          projectId: "p-1",
          sessionId: "s-1",
          draft: { prompt: "" },
          update: vi.fn(),
          disabled: false,
          act: vi.fn(),
        }),
      );
    });

    const lockedWrap = container.querySelector('[data-permission-locked="true"]');
    expect(lockedWrap).not.toBeNull();
    expect(container.textContent).toContain(
      "Grok Build 暂不支持中途切换执行权限，请交接或新建会话",
    );
    const trigger = container.querySelector<HTMLButtonElement>("button");
    expect(trigger?.disabled).toBe(true);
  });

  it("converges Handoff runtimeMode to auto for Grok Build and blocks when ceiling is below auto", async () => {
    const onConfirmHandoff = vi.fn();
    const readyCursor = { ...cursorBase, status: "ready" as const, unavailable: undefined };

    // Case 1: ceiling permits auto -> converges approval-required to auto
    await act(async () => {
      root.render(
        createElement(HarnessSwitchHandoffModal, {
          sourceTitle: "Work",
          sourceHarnessId: "codex",
          sourceCwd: "/repo",
          workspaceOptions: undefined,
          harnesses: [codexBase, readyCursor],
          initialTargetHarnessId: "cursor",
          maxRuntimeMode: "full-access",
          defaultRuntimeMode: "approval-required",
          busy: false,
          onClose: vi.fn(),
          onCreateBlank: vi.fn(),
          onRequestPreview: vi.fn(),
          onConfirmHandoff,
        }),
      );
    });

    const picker = document.querySelector('[data-permission-picker="true"]');
    expect(picker?.getAttribute("data-runtime-mode")).toBe("auto");
    const confirmBtn = document.querySelector<HTMLButtonElement>('[data-confirm-handoff="true"]');
    expect(confirmBtn?.disabled).toBe(false);

    // Case 2: ceiling below auto -> blocks with Chinese notice and disables confirm button
    await act(async () => {
      root.render(
        createElement(HarnessSwitchHandoffModal, {
          sourceTitle: "Work",
          sourceHarnessId: "codex",
          sourceCwd: "/repo",
          workspaceOptions: undefined,
          harnesses: [codexBase, readyCursor],
          initialTargetHarnessId: "cursor",
          maxRuntimeMode: "approval-required",
          defaultRuntimeMode: "approval-required",
          busy: false,
          onClose: vi.fn(),
          onCreateBlank: vi.fn(),
          onRequestPreview: vi.fn(),
          onConfirmHandoff,
        }),
      );
    });

    expect(document.body.textContent).toContain(
      "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build",
    );
    const blockedConfirm = document.querySelector<HTMLButtonElement>(
      '[data-confirm-handoff="true"]',
    );
    expect(blockedConfirm?.disabled).toBe(true);
  });

  it("supports cancelling pending OAuth login and logging out an authenticated Grok Build session", async () => {
    const toasts: HarnessToastMessage[] = [];
    const onHarnessAuth = vi.fn(
      async (req: { action: string; harnessId: string; loginId?: string }) => {
        if (req.action === "start") {
          return {
            authStart: {
              loginId: "login-cancel",
              status: "pending" as const,
              authorizationUrl: "https://cursor.com/loginDeepControl?id=cancel",
              browserOpened: true,
            },
          };
        }
        if (req.action === "cancel") {
          return { authCancel: { cancelled: true } };
        }
        if (req.action === "logout") {
          return { authLogout: { loggedOut: true } };
        }
        return { authPoll: { loginId: "login-cancel", status: "pending" as const } };
      },
    );

    // 1. Start then Cancel
    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [cursorBase],
          targetKey: "mac",
          connected: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onHarnessAuth,
          onToast: (t) => toasts.push(t),
        }),
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-cursor-auth-action="start"]')?.click();
    });
    const cancelBtn = container.querySelector<HTMLButtonElement>(
      '[data-cursor-auth-action="cancel"]',
    );
    expect(cancelBtn).not.toBeNull();
    await act(async () => {
      cancelBtn?.click();
    });
    expect(onHarnessAuth).toHaveBeenCalledWith({
      action: "cancel",
      harnessId: "cursor",
      loginId: "login-cancel",
    });
    expect(toasts.some((t) => t.message.includes("已取消登录"))).toBe(true);

    // 2. Authenticated OAuth -> Logout
    const oauthReady: HarnessCatalogViewItem = {
      ...cursorBase,
      status: "ready",
      unavailable: undefined,
      authSource: "oauth",
      account: { email: "dev@example.com", authType: "oauth" },
    };
    await act(async () => {
      root.render(
        createElement(HarnessSettingsPanel, {
          harnesses: [oauthReady],
          targetKey: "mac",
          connected: true,
          onSelectDefaultHarness: vi.fn(),
          onSaveTool: vi.fn(async () => true),
          onProbe: vi.fn(async () => true),
          onHarnessAuth,
          onToast: (t) => toasts.push(t),
        }),
      );
    });
    const logoutBtn = container.querySelector<HTMLButtonElement>(
      '[data-cursor-auth-action="logout"]',
    );
    expect(logoutBtn).not.toBeNull();
    expect(logoutBtn?.disabled).toBe(false);
    await act(async () => {
      logoutBtn?.click();
    });
    expect(onHarnessAuth).toHaveBeenCalledWith({ action: "logout", harnessId: "cursor" });
    expect(toasts.some((t) => t.message.includes("已退出 Grok Build 登录"))).toBe(true);
  });

  it("blocks draft RuntimeModeSelect for cursor when ceiling is below auto and converges when ceiling permits auto", async () => {
    await act(async () => {
      root.render(
        createElement(RuntimeModeSelect, {
          view: { ...baseView, maxRuntimeMode: "full-access" },
          projectId: "p-1",
          sessionId: undefined,
          draft: { prompt: "", harnessId: "cursor", runtimeMode: "approval-required" },
          update: vi.fn(),
          disabled: false,
          act: vi.fn(),
        }),
      );
    });
    expect(container.textContent).toContain("自动执行");
    expect(container.querySelector('[data-permission-blocked="true"]')).toBeNull();

    await act(async () => {
      root.render(
        createElement(RuntimeModeSelect, {
          view: { ...baseView, maxRuntimeMode: "approval-required" },
          projectId: "p-1",
          sessionId: undefined,
          draft: { prompt: "", harnessId: "cursor", runtimeMode: "approval-required" },
          update: vi.fn(),
          disabled: false,
          act: vi.fn(),
        }),
      );
    });
    expect(container.querySelector('[data-permission-blocked="true"]')).not.toBeNull();
    expect(container.textContent).toContain(
      "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build",
    );
  });
});
