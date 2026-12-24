import type { HarnessId } from "@koto/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsResult } from "../settings-access.ts";

export interface HarnessOAuthLoginState {
  readonly loginId: string;
  readonly authorizationUrl?: string | undefined;
}

export interface HarnessOAuthToast {
  readonly message: string;
  readonly tone?: "default" | "danger" | undefined;
}

export type HarnessOAuthAction =
  | { readonly action: "start"; readonly harnessId: HarnessId }
  | { readonly action: "poll"; readonly harnessId: HarnessId; readonly loginId: string }
  | { readonly action: "cancel"; readonly harnessId: HarnessId; readonly loginId?: string }
  | { readonly action: "logout"; readonly harnessId: HarnessId };

export type HarnessOAuthHandler = (
  request: HarnessOAuthAction,
) => Promise<SettingsResult | undefined>;

export interface UseHarnessOAuthOptions {
  readonly harnessId: HarnessId;
  readonly connected: boolean;
  readonly disabled?: boolean | undefined;
  readonly onAuth?: HarnessOAuthHandler | undefined;
  readonly onCompleted?: (() => void) | undefined;
  readonly onLoggedOut?: (() => void) | undefined;
  readonly onToast?: ((toast: HarnessOAuthToast) => void) | undefined;
  readonly pollIntervalMs?: number | undefined;
}

const DEFAULT_START_ERROR = "无法启动 Grok Build 登录，请稍后重试";
const DEFAULT_POLL_ERROR = "Grok Build 登录失败，请稍后重试";

export function useHarnessOAuth({
  harnessId,
  connected,
  disabled = false,
  onAuth,
  onCompleted,
  onLoggedOut,
  onToast,
  pollIntervalMs = 1500,
}: UseHarnessOAuthOptions) {
  const [authLogin, setAuthLogin] = useState<HarnessOAuthLoginState | undefined>(undefined);
  const [authPending, setAuthPending] = useState(false);
  const [authError, setAuthError] = useState<string | undefined>(undefined);
  const pollInflightRef = useRef(false);

  useEffect(() => {
    if (!authLogin || !onAuth || !connected) return;
    let active = true;
    const poll = async () => {
      if (!active || pollInflightRef.current) return;
      pollInflightRef.current = true;
      try {
        const res = await onAuth({
          action: "poll",
          harnessId,
          loginId: authLogin.loginId,
        });
        if (!active || !res || !("authPoll" in res)) return;
        const { status, error } = res.authPoll;
        if (status === "completed") {
          setAuthLogin(undefined);
          setAuthError(undefined);
          onCompleted?.();
          onToast?.({ message: "已登录 Grok Build" });
        } else if (status === "failed") {
          setAuthLogin(undefined);
          const message = error?.trim() || DEFAULT_POLL_ERROR;
          setAuthError(message);
          onToast?.({ message, tone: "danger" });
        } else if (status === "cancelled") {
          setAuthLogin(undefined);
          onToast?.({ message: "已取消登录" });
        }
      } catch {
        // Keep polling while user completes browser login; explicit cancel stops it.
      } finally {
        pollInflightRef.current = false;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, pollIntervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authLogin, connected, harnessId, onAuth, onCompleted, onToast, pollIntervalMs]);

  const start = useCallback(async () => {
    if (!connected || disabled || authPending || !onAuth) return;
    setAuthPending(true);
    setAuthError(undefined);
    try {
      const res = await onAuth({ action: "start", harnessId });
      if (!res || !("authStart" in res)) {
        setAuthError(DEFAULT_START_ERROR);
        onToast?.({ message: DEFAULT_START_ERROR, tone: "danger" });
        return;
      }
      const { loginId, status, authorizationUrl, browserOpened, browserWarning, error } =
        res.authStart;
      if (status === "completed") {
        setAuthLogin(undefined);
        setAuthError(undefined);
        onCompleted?.();
        onToast?.({ message: "已登录 Grok Build" });
      } else if (status === "failed") {
        setAuthLogin(undefined);
        const message = error?.trim() || DEFAULT_START_ERROR;
        setAuthError(message);
        onToast?.({ message, tone: "danger" });
      } else if (status === "cancelled") {
        setAuthLogin(undefined);
        onToast?.({ message: "已取消登录" });
      } else {
        setAuthLogin({ loginId, authorizationUrl });
        if (browserWarning) {
          onToast?.({ message: browserWarning });
        } else if (browserOpened) {
          onToast?.({ message: "已在浏览器中打开 Grok Build 登录页" });
        } else if (authorizationUrl) {
          onToast?.({ message: "请点击「打开登录页」完成浏览器授权" });
        }
      }
    } catch {
      const message = "无法启动 Grok Build 登录，请检查设备连接后重试";
      setAuthError(message);
      onToast?.({ message, tone: "danger" });
    } finally {
      setAuthPending(false);
    }
  }, [authPending, connected, disabled, harnessId, onAuth, onCompleted, onToast]);

  const cancel = useCallback(async () => {
    if (!connected || !onAuth || !authLogin) return;
    const loginId = authLogin.loginId;
    setAuthLogin(undefined);
    try {
      await onAuth({ action: "cancel", harnessId, loginId });
      onToast?.({ message: "已取消登录" });
    } catch {
      onToast?.({ message: "已停止等待登录" });
    }
  }, [authLogin, connected, harnessId, onAuth, onToast]);

  const logout = useCallback(async () => {
    if (!connected || disabled || authPending || !onAuth) return;
    setAuthPending(true);
    try {
      const res = await onAuth({ action: "logout", harnessId });
      if (res && "authLogout" in res) {
        setAuthLogin(undefined);
        setAuthError(undefined);
        onLoggedOut?.();
        onToast?.({ message: "已退出 Grok Build 登录" });
      } else {
        onToast?.({ message: "退出登录失败，请稍后重试", tone: "danger" });
      }
    } catch {
      onToast?.({ message: "退出登录失败，请检查设备连接后重试", tone: "danger" });
    } finally {
      setAuthPending(false);
    }
  }, [authPending, connected, disabled, harnessId, onAuth, onLoggedOut, onToast]);

  return {
    authLogin,
    authPending,
    authError,
    start,
    cancel,
    logout,
  };
}
