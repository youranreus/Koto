import { Button, Icon, Input, Select, Switch } from "@koto/design";
import type { HarnessConfigPatch, HarnessConfigRecord, HarnessId } from "@koto/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { HARNESS_TERMINAL_ACTIONS } from "../desktop/system-controller.ts";
import type { LocalView } from "../onboarding-types.ts";
import { thinkingLevelName } from "../session-options.tsx";
import {
  type HarnessAuthSettingsRequest,
  type SettingsResult,
  settingsGesture,
} from "../settings-access.ts";
import type { SystemIntent } from "../system-types.ts";
import { HARNESS_ORDER, HarnessMark, toolForHarnessId } from "./harness-meta.tsx";

export type HarnessCatalogViewItem = LocalView["harnesses"][number];

const HIDDEN_HARNESS_IDS = new Set<string>(["acp"]);

export interface HarnessToastMessage {
  readonly message: string;
  readonly tone?: "default" | "danger" | undefined;
}

interface HarnessHomeMeta {
  readonly label: string;
  readonly description: string;
  readonly placeholder: string;
}

interface HarnessRuntimeMeta {
  readonly cliPlaceholder: string;
  readonly argsPlaceholder: string;
  readonly argsDescription: string;
  readonly home?: HarnessHomeMeta;
}

const HARNESS_RUNTIME_META: Readonly<Record<HarnessId, HarnessRuntimeMeta>> = {
  codex: {
    cliPlaceholder: "codex",
    argsPlaceholder: "例如 --profile work",
    argsDescription: "启动会话时传给 codex app-server 的额外 CLI 参数",
    home: {
      label: "CODEX_HOME 路径",
      description: "自定义 Codex 主目录和配置目录",
      placeholder: "~/.codex",
    },
  },
  claude: {
    cliPlaceholder: "claude",
    argsPlaceholder: "例如 --verbose",
    argsDescription: "启动会话时传给 Claude Code 的额外 CLI 参数",
    home: {
      label: "CLAUDE_CONFIG_DIR 路径",
      description: "自定义 Claude Code 配置目录",
      placeholder: "~/.claude",
    },
  },
  antigravity: {
    cliPlaceholder: "agy",
    argsPlaceholder: "例如 --no-server",
    argsDescription: "启动会话时传给 agy acp 的额外 CLI 参数",
  },
  cursor: {
    cliPlaceholder: "",
    argsPlaceholder: "",
    argsDescription: "Grok Build 使用内置 SDK，无需配置 CLI 参数",
  },
  acp: {
    cliPlaceholder: "例如 /usr/local/bin/cursor-agent",
    argsPlaceholder: "例如 acp",
    argsDescription: "启动自定义 ACP 智能体时传入的 CLI 参数",
  },
};

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface EnvRow {
  readonly rowId: string;
  key: string;
  value: string;
}

function parseCliArgsInput(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === undefined) continue;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

function formatCliArgsInput(args?: readonly string[]): string {
  if (!args || args.length === 0) return "";
  return args
    .map((arg) => (/[\s"'\\]/.test(arg) ? `"${arg.replace(/(["\\])/g, "\\$1")}"` : arg))
    .join(" ");
}

function formatVersionBadge(version?: string): string | undefined {
  if (!version) return undefined;
  const trimmed = version.trim();
  if (!trimmed) return undefined;
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function envRowsFromRecord(env?: Readonly<Record<string, string>>): EnvRow[] {
  if (!env) return [];
  return Object.entries(env).map(([key, value], idx) => ({
    rowId: `${idx}-${key}`,
    key,
    value,
  }));
}

function envSignature(rows: readonly EnvRow[]): string {
  return JSON.stringify(
    rows
      .map((row) => [row.key.trim(), row.value] as const)
      .filter(([key]) => key.length > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

function recordEnvSignature(env?: Readonly<Record<string, string>>): string {
  if (!env) return "[]";
  return JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b)));
}

function statusDotKind(
  h: HarnessCatalogViewItem,
  effectiveEnabled = h.enabled !== false,
): "ready" | "attention" | "muted" {
  if (!effectiveEnabled) return "muted";
  if (!h.unavailable && h.status === "ready") return "ready";
  if (h.status === "not_authenticated") return "attention";
  return "muted";
}

function formatAccountSummary(h: HarnessCatalogViewItem): string | undefined {
  const parts: string[] = [];
  if (h.account?.email) parts.push(h.account.email);
  if (h.account?.plan) parts.push(h.account.plan);
  if (h.account?.organization && h.account.organization !== h.account.plan) {
    parts.push(h.account.organization);
  }
  if (parts.length === 0) return undefined;
  return h.account?.email ? `已认证身份：${parts.join(" · ")}` : `当前套餐：${parts.join(" · ")}`;
}

export type HarnessAuthAction =
  | { readonly action: "start"; readonly harnessId: HarnessId }
  | { readonly action: "poll"; readonly harnessId: HarnessId; readonly loginId: string }
  | { readonly action: "cancel"; readonly harnessId: HarnessId; readonly loginId?: string }
  | { readonly action: "logout"; readonly harnessId: HarnessId };

export interface HarnessSettingsPanelProps {
  readonly harnesses: readonly HarnessCatalogViewItem[];
  readonly configs?: readonly HarnessConfigRecord[] | undefined;
  readonly targetKey?: string | undefined;
  readonly connected: boolean;
  readonly remote?: boolean | undefined;
  readonly defaultHarnessId?: string | undefined;
  readonly onSelectDefaultHarness: (harnessId: string) => void;
  readonly onLoadConfigs?: () => Promise<void>;
  readonly onSaveTool: (patch: HarnessConfigPatch) => Promise<boolean>;
  readonly onProbe: () => Promise<boolean>;
  readonly onHarnessAuth?:
    | ((request: HarnessAuthAction) => Promise<SettingsResult | undefined>)
    | undefined;
  readonly onOpenAuthUrl?: ((url: string) => void) | undefined;
  readonly onRefreshAfterAuth?: (() => void) | undefined;
  readonly onRunTerminalAction?:
    | ((intent: Extract<SystemIntent, { kind: "terminal" }>) => void)
    | undefined;
  readonly onToast?: ((toast: HarnessToastMessage) => void) | undefined;
}

export function HarnessSettingsPanel({
  harnesses,
  configs,
  targetKey,
  connected,
  remote,
  defaultHarnessId,
  onSelectDefaultHarness,
  onLoadConfigs,
  onSaveTool,
  onProbe,
  onHarnessAuth,
  onOpenAuthUrl,
  onRefreshAfterAuth,
  onRunTerminalAction,
  onToast,
}: HarnessSettingsPanelProps) {
  const ordered = useMemo(
    () =>
      harnesses
        .filter((h) => !HIDDEN_HARNESS_IDS.has(h.id))
        .sort((a, b) => {
          const ai = HARNESS_ORDER.indexOf(a.id as (typeof HARNESS_ORDER)[number]);
          const bi = HARNESS_ORDER.indexOf(b.id as (typeof HARNESS_ORDER)[number]);
          return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
        }),
    [harnesses],
  );

  const [selectedId, setSelectedId] = useState<string>(
    () => ordered.find((h) => !h.unavailable)?.id ?? ordered[0]?.id ?? "codex",
  );

  useEffect(() => {
    if (connected) {
      void onLoadConfigs?.();
    }
  }, [connected, onLoadConfigs]);

  const active = ordered.find((h) => h.id === selectedId) ?? ordered[0];
  const activeConfig = configs?.find((c) => c.harnessId === active?.id);

  if (!active) {
    return (
      <div className="appearance">
        <h3>编码工具</h3>
        <div className="formGroup">
          <p>暂无可用编码工具，请确认本机后台服务已连接。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="appearance harnessSettingsRoot">
      <div className="harnessTabBar" role="tablist" aria-label="选择编码工具">
        {ordered.map((h) => {
          const isSelected = h.id === active.id;
          const dot = statusDotKind(h);
          return (
            <button
              key={h.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`harnessTabBtn${isSelected ? " isSelected" : ""}`}
              data-harness-tab={h.id}
              onClick={() => setSelectedId(h.id)}
            >
              <HarnessMark tool={toolForHarnessId(h.id)} size={16} decorative />
              <span className="harnessTabLabel">{h.name}</span>
              <span className={`harnessStatusDot is-${dot}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <HarnessDetailSection
        key={active.id}
        harness={active}
        config={activeConfig}
        targetKey={targetKey}
        connected={connected}
        remote={remote}
        isDefaultHarness={defaultHarnessId === active.id}
        onSelectDefaultHarness={onSelectDefaultHarness}
        onSaveTool={onSaveTool}
        onProbe={onProbe}
        onHarnessAuth={onHarnessAuth}
        onOpenAuthUrl={onOpenAuthUrl}
        onRefreshAfterAuth={onRefreshAfterAuth}
        onRunTerminalAction={onRunTerminalAction}
        onToast={onToast}
      />
    </div>
  );
}

interface HarnessDetailSectionProps {
  readonly harness: HarnessCatalogViewItem;
  readonly config?: HarnessConfigRecord | undefined;
  readonly targetKey?: string | undefined;
  readonly connected: boolean;
  readonly remote?: boolean | undefined;
  readonly isDefaultHarness: boolean;
  readonly onSelectDefaultHarness: (harnessId: string) => void;
  readonly onSaveTool: (patch: HarnessConfigPatch) => Promise<boolean>;
  readonly onProbe: () => Promise<boolean>;
  readonly onHarnessAuth?:
    | ((request: HarnessAuthAction) => Promise<SettingsResult | undefined>)
    | undefined;
  readonly onOpenAuthUrl?: ((url: string) => void) | undefined;
  readonly onRefreshAfterAuth?: (() => void) | undefined;
  readonly onRunTerminalAction?:
    | ((intent: Extract<SystemIntent, { kind: "terminal" }>) => void)
    | undefined;
  readonly onToast?: ((toast: HarnessToastMessage) => void) | undefined;
}

function HarnessDetailSection({
  harness,
  config,
  targetKey,
  connected,
  remote,
  isDefaultHarness,
  onSelectDefaultHarness,
  onSaveTool,
  onProbe,
  onHarnessAuth,
  onOpenAuthUrl,
  onRefreshAfterAuth,
  onRunTerminalAction,
  onToast,
}: HarnessDetailSectionProps) {
  const harnessId = harness.id as HarnessId;
  const runtimeMeta = HARNESS_RUNTIME_META[harnessId] ?? HARNESS_RUNTIME_META.acp;
  const requiresCliPath = harness.capabilities?.requiresCliPath !== false && harnessId !== "cursor";
  const supportsBrowserOAuth = harnessId === "cursor";
  const isApiKeyOverride = supportsBrowserOAuth && harness.authSource === "api_key";
  const isOAuthAuthenticated =
    supportsBrowserOAuth &&
    !isApiKeyOverride &&
    (harness.status === "ready" || harness.authSource === "oauth");
  const defaultDisplayName = harness.defaultDisplayName ?? harness.name;
  const versionBadge = formatVersionBadge(harness.version);
  const accountSummary = formatAccountSummary(harness);

  const persistedDisplayName = config?.displayName ?? harness.customDisplayName ?? "";
  const persistedCliPath = config?.cliPath ?? "";
  const persistedCliArgs = formatCliArgsInput(config?.cliArgs);
  const persistedHomeDir = config?.homeDir ?? "";
  const persistedEnabled = harness.enabled !== false;

  const [displayName, setDisplayName] = useState(persistedDisplayName);
  const [cliPath, setCliPath] = useState(persistedCliPath);
  const [cliArgs, setCliArgs] = useState(persistedCliArgs);
  const [homeDir, setHomeDir] = useState(persistedHomeDir);
  const [envRows, setEnvRows] = useState<EnvRow[]>(() => envRowsFromRecord(config?.env));
  const [envCounter, setEnvCounter] = useState(1);

  const [modelFilter, setModelFilter] = useState("");
  const [addingModel, setAddingModel] = useState(false);
  const [newModelId, setNewModelId] = useState("");
  const [newModelName, setNewModelName] = useState("");
  const [probing, setProbing] = useState(false);
  const [authPending, setAuthPending] = useState(false);
  const [authLogin, setAuthLogin] = useState<
    { readonly loginId: string; readonly authorizationUrl?: string | undefined } | undefined
  >(undefined);
  const pollInflightRef = useRef(false);

  // Optimistic local state for instantaneous toggles & default selection without disabling controls.
  // Each override stores the server baseline it was applied against, so it expires automatically
  // as soon as server props update without extra effects or flicker.
  const serverHiddenKey = JSON.stringify(config?.hiddenModels ?? harness.hiddenModels ?? []);
  const [optimisticEnabled, setOptimisticEnabled] = useState<
    { baseline: boolean; value: boolean } | undefined
  >(undefined);
  const [optimisticDefaultModel, setOptimisticDefaultModel] = useState<
    { baseline: string | undefined; value: string } | undefined
  >(undefined);
  const [optimisticThinking, setOptimisticThinking] = useState<
    { baseline: string; value: string } | undefined
  >(undefined);
  const [optimisticHidden, setOptimisticHidden] = useState<
    { baseline: string; value: ReadonlySet<string> } | undefined
  >(undefined);

  // Guard against duplicate submits when Enter triggers save followed immediately by blur.
  const lastSubmittedDisplayNameRef = useRef<string>(persistedDisplayName);
  const lastSubmittedRuntimeRef = useRef<string>(
    JSON.stringify([persistedCliPath, persistedCliArgs, persistedHomeDir]),
  );
  const lastSubmittedEnvRef = useRef<string>(recordEnvSignature(config?.env));

  useEffect(() => {
    setDisplayName(persistedDisplayName);
    lastSubmittedDisplayNameRef.current = persistedDisplayName;
  }, [persistedDisplayName]);

  useEffect(() => {
    setCliPath(persistedCliPath);
    setCliArgs(persistedCliArgs);
    setHomeDir(persistedHomeDir);
    lastSubmittedRuntimeRef.current = JSON.stringify([
      persistedCliPath,
      persistedCliArgs,
      persistedHomeDir,
    ]);
  }, [persistedCliPath, persistedCliArgs, persistedHomeDir]);

  useEffect(() => {
    setEnvRows(envRowsFromRecord(config?.env));
    lastSubmittedEnvRef.current = recordEnvSignature(config?.env);
  }, [config?.env]);

  const serverHiddenSet = useMemo(
    () => new Set(config?.hiddenModels ?? harness.hiddenModels ?? []),
    [config?.hiddenModels, harness.hiddenModels],
  );
  const hiddenSet =
    optimisticHidden?.baseline === serverHiddenKey ? optimisticHidden.value : serverHiddenSet;
  const customModelsList = useMemo(
    () => config?.customModels ?? harness.customModels ?? [],
    [config?.customModels, harness.customModels],
  );
  const customModelIds = useMemo(
    () => new Set(customModelsList.map((m) => m.id)),
    [customModelsList],
  );

  const normalizedQuery = modelFilter.trim().toLowerCase();
  const filteredModels = useMemo(() => {
    if (!normalizedQuery) return harness.models;
    return harness.models.filter(
      (m) =>
        m.id.toLowerCase().includes(normalizedQuery) ||
        m.name.toLowerCase().includes(normalizedQuery),
    );
  }, [harness.models, normalizedQuery]);

  const visibleModels = filteredModels.filter((m) => !hiddenSet.has(m.id));
  const hiddenModels = filteredModels.filter((m) => hiddenSet.has(m.id));
  const totalModelsCount = harness.models.length;
  const totalHiddenCount = harness.models.filter((m) => hiddenSet.has(m.id)).length;
  const allHidden = totalModelsCount > 0 && totalHiddenCount >= totalModelsCount;

  const disconnected = !connected || Boolean(remote);
  const authDisconnected = !connected;
  const toolGesture = targetKey
    ? settingsGesture({ kind: "tool", targetKey, patch: { harnessId, enabled: true } })
    : undefined;
  const probeGesture = targetKey ? settingsGesture({ kind: "probe", targetKey }) : undefined;
  const authStartGesture = targetKey
    ? settingsGesture({
        kind: "harnessAuth",
        targetKey,
        action: "start",
        harnessId,
      } satisfies HarnessAuthSettingsRequest)
    : undefined;
  const authCancelGesture = targetKey
    ? settingsGesture({
        kind: "harnessAuth",
        targetKey,
        action: "cancel",
        harnessId,
      } satisfies HarnessAuthSettingsRequest)
    : undefined;
  const authLogoutGesture = targetKey
    ? settingsGesture({
        kind: "harnessAuth",
        targetKey,
        action: "logout",
        harnessId,
      } satisfies HarnessAuthSettingsRequest)
    : undefined;

  useEffect(() => {
    if (!authLogin || !onHarnessAuth || !connected) return;
    let active = true;
    const poll = async () => {
      if (!active || pollInflightRef.current) return;
      pollInflightRef.current = true;
      try {
        const res = await onHarnessAuth({
          action: "poll",
          harnessId,
          loginId: authLogin.loginId,
        });
        if (!active || !res || !("authPoll" in res)) return;
        const { status } = res.authPoll;
        if (status === "completed") {
          setAuthLogin(undefined);
          onRefreshAfterAuth?.();
          onToast?.({ message: "已登录 Grok Build" });
        } else if (status === "failed") {
          setAuthLogin(undefined);
          onToast?.({ message: "Grok Build 登录失败，请稍后重试", tone: "danger" });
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
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authLogin, connected, harnessId, onHarnessAuth, onRefreshAfterAuth, onToast]);

  async function handleStartOAuth() {
    if (authDisconnected || authPending || !onHarnessAuth || isApiKeyOverride) return;
    setAuthPending(true);
    try {
      const res = await onHarnessAuth({ action: "start", harnessId });
      if (!res || !("authStart" in res)) {
        onToast?.({ message: "无法启动 Grok Build 登录，请稍后重试", tone: "danger" });
        return;
      }
      const { loginId, status, authorizationUrl, browserOpened, browserWarning } = res.authStart;
      if (status === "completed") {
        setAuthLogin(undefined);
        onRefreshAfterAuth?.();
        onToast?.({ message: "已登录 Grok Build" });
      } else if (status === "failed") {
        setAuthLogin(undefined);
        onToast?.({ message: "无法启动 Grok Build 登录，请稍后重试", tone: "danger" });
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
      onToast?.({ message: "无法启动 Grok Build 登录，请检查设备连接后重试", tone: "danger" });
    } finally {
      setAuthPending(false);
    }
  }

  async function handleCancelOAuth() {
    if (authDisconnected || !onHarnessAuth || !authLogin) return;
    const loginId = authLogin.loginId;
    setAuthLogin(undefined);
    try {
      await onHarnessAuth({ action: "cancel", harnessId, loginId });
      onToast?.({ message: "已取消登录" });
    } catch {
      onToast?.({ message: "已停止等待登录" });
    }
  }

  async function handleLogoutOAuth() {
    if (authDisconnected || authPending || !onHarnessAuth || isApiKeyOverride) return;
    setAuthPending(true);
    try {
      const res = await onHarnessAuth({ action: "logout", harnessId });
      if (res && "authLogout" in res) {
        setAuthLogin(undefined);
        onRefreshAfterAuth?.();
        onToast?.({ message: "已退出 Grok Build 登录" });
      } else {
        onToast?.({ message: "退出登录失败，请稍后重试", tone: "danger" });
      }
    } catch {
      onToast?.({ message: "退出登录失败，请检查设备连接后重试", tone: "danger" });
    } finally {
      setAuthPending(false);
    }
  }

  async function commitPatch(
    patch: HarnessConfigPatch,
    options?: { message?: string; onFail?: () => void },
  ): Promise<boolean> {
    const ok = await onSaveTool(patch).catch(() => false);
    if (ok) {
      if (options?.message) {
        onToast?.({ message: options.message });
      }
    } else {
      options?.onFail?.();
      onToast?.({ message: "保存失败，请检查本机服务连接后重试。", tone: "danger" });
    }
    return ok;
  }

  async function saveDisplayName() {
    if (disconnected) return;
    const trimmed = displayName.trim();
    if (trimmed === persistedDisplayName || trimmed === lastSubmittedDisplayNameRef.current) return;
    lastSubmittedDisplayNameRef.current = trimmed;
    await commitPatch(
      { harnessId, displayName: trimmed },
      {
        message: trimmed ? "显示名称已更新" : "已恢复默认名称",
        onFail: () => {
          lastSubmittedDisplayNameRef.current = persistedDisplayName;
        },
      },
    );
  }

  async function saveRuntime() {
    if (disconnected) return;
    const nextCliPath = cliPath.trim();
    const nextCliArgs = cliArgs.trim();
    const nextHomeDir = runtimeMeta.home !== undefined ? homeDir.trim() : "";
    const sig = JSON.stringify([nextCliPath, nextCliArgs, nextHomeDir]);
    const persistedSig = JSON.stringify([persistedCliPath, persistedCliArgs, persistedHomeDir]);
    if (sig === persistedSig || sig === lastSubmittedRuntimeRef.current) return;
    lastSubmittedRuntimeRef.current = sig;
    const patch: HarnessConfigPatch = {
      harnessId,
      cliPath: nextCliPath,
      cliArgs: parseCliArgsInput(nextCliArgs),
      ...(runtimeMeta.home !== undefined ? { homeDir: nextHomeDir } : {}),
    };
    await commitPatch(patch, {
      message: "运行环境已保存并重新检查",
      onFail: () => {
        lastSubmittedRuntimeRef.current = persistedSig;
      },
    });
  }

  async function saveEnvVars(rowsToSave: readonly EnvRow[] = envRows) {
    if (disconnected) return;
    const invalid = rowsToSave.find((row) => {
      const trimmed = row.key.trim();
      return trimmed.length > 0 && !ENV_KEY_PATTERN.test(trimmed);
    });
    if (invalid) return;
    const nextSig = envSignature(rowsToSave);
    const persistedSig = recordEnvSignature(config?.env);
    if (nextSig === persistedSig || nextSig === lastSubmittedEnvRef.current) return;
    lastSubmittedEnvRef.current = nextSig;
    const envObj: Record<string, string> = {};
    for (const row of rowsToSave) {
      const key = row.key.trim();
      if (!key) continue;
      envObj[key] = row.value;
    }
    await commitPatch(
      { harnessId, env: envObj },
      {
        message: "环境变量已更新",
        onFail: () => {
          lastSubmittedEnvRef.current = persistedSig;
        },
      },
    );
  }

  async function toggleHarnessEnabled(checked: boolean) {
    if (disconnected) return;
    const prev = optimisticEnabled;
    setOptimisticEnabled({ baseline: persistedEnabled, value: checked });
    await commitPatch(
      { harnessId, enabled: checked },
      {
        onFail: () => setOptimisticEnabled(prev),
      },
    );
  }

  async function toggleModelVisible(modelId: string, show: boolean) {
    if (disconnected) return;
    const prev = optimisticHidden;
    const next = new Set(hiddenSet);
    if (show) {
      next.delete(modelId);
    } else {
      next.add(modelId);
    }
    setOptimisticHidden({ baseline: serverHiddenKey, value: next });
    await commitPatch(
      { harnessId, hiddenModels: Array.from(next) },
      {
        onFail: () => setOptimisticHidden(prev),
      },
    );
  }

  async function toggleAllModels() {
    if (disconnected || totalModelsCount === 0) return;
    const prev = optimisticHidden;
    const nextHidden = allHidden ? [] : harness.models.map((m) => m.id);
    setOptimisticHidden({ baseline: serverHiddenKey, value: new Set(nextHidden) });
    await commitPatch(
      { harnessId, hiddenModels: nextHidden },
      {
        onFail: () => setOptimisticHidden(prev),
      },
    );
  }

  async function selectDefaultModel(modelId: string) {
    if (disconnected) return;
    const prevDefault = optimisticDefaultModel;
    const prevHidden = optimisticHidden;
    const nextHidden = new Set(hiddenSet);
    const unhid = nextHidden.delete(modelId);
    setOptimisticDefaultModel({ baseline: harness.defaultModel, value: modelId });
    if (unhid) setOptimisticHidden({ baseline: serverHiddenKey, value: nextHidden });
    const patch: HarnessConfigPatch = {
      harnessId,
      defaultModel: modelId,
      ...(unhid ? { hiddenModels: Array.from(nextHidden) } : {}),
    };
    await commitPatch(patch, {
      onFail: () => {
        setOptimisticDefaultModel(prevDefault);
        setOptimisticHidden(prevHidden);
      },
    });
  }

  const duplicateModel = harness.models.some((m) => m.id === newModelId.trim());
  async function addCustomModel() {
    const id = newModelId.trim();
    const name = newModelName.trim();
    if (!id || disconnected) return;
    if (duplicateModel) return;
    const nextCustom = [...customModelsList, { id, ...(name ? { name } : {}) }];
    const ok = await commitPatch(
      { harnessId, customModels: nextCustom },
      { message: `已添加自定义模型 ${name || id}` },
    );
    if (ok) {
      setNewModelId("");
      setNewModelName("");
      setAddingModel(false);
    }
  }

  async function removeCustomModel(modelId: string) {
    if (disconnected) return;
    const nextCustom = customModelsList.filter((m) => m.id !== modelId);
    const nextHidden = Array.from(hiddenSet).filter((id) => id !== modelId);
    const patch: HarnessConfigPatch = {
      harnessId,
      customModels: nextCustom,
      ...(nextHidden.length !== hiddenSet.size ? { hiddenModels: nextHidden } : {}),
      ...(harness.configuredDefaultModel === modelId ? { defaultModel: "" } : {}),
    };
    await commitPatch(patch, { message: `已移除自定义模型 ${modelId}` });
  }

  async function handleProbe() {
    if (disconnected || probing) return;
    setProbing(true);
    try {
      const ok = await onProbe();
      onToast?.(
        ok
          ? { message: "已重新检查编码工具状态" }
          : { message: "暂时无法检查编码工具状态，请确认已安装并登录后重试。", tone: "danger" },
      );
    } finally {
      setProbing(false);
    }
  }

  const effectiveEnabled =
    optimisticEnabled !== undefined && optimisticEnabled.baseline === persistedEnabled
      ? optimisticEnabled.value
      : persistedEnabled;
  const effectiveDefaultModel =
    optimisticDefaultModel !== undefined && optimisticDefaultModel.baseline === harness.defaultModel
      ? optimisticDefaultModel.value
      : harness.defaultModel;
  const persistedThinking = config?.defaultThinkingLevel ?? "";
  const effectiveThinking =
    optimisticThinking !== undefined && optimisticThinking.baseline === persistedThinking
      ? optimisticThinking.value
      : persistedThinking;
  const activeModelObj = harness.models.find((m) => m.id === effectiveDefaultModel);
  const thinkingLevels = activeModelObj?.levels ?? [];
  const statusLabel = !effectiveEnabled ? "未启用" : (harness.unavailable ?? "已就绪");
  const statusTone = statusDotKind(harness, effectiveEnabled);

  return (
    <div className="harnessSection" data-harness-section={harness.id}>
      <div className="harnessHeaderRow">
        <div className="harnessHeaderIdentity">
          <HarnessMark tool={toolForHarnessId(harness.id)} size={22} decorative />
          <h3>{harness.name}</h3>
          {versionBadge && (
            <span className="harnessVersionPill" data-harness-version={harness.version}>
              {versionBadge}
            </span>
          )}
        </div>
        <div className="harnessHeaderActions">
          {!harness.unavailable && effectiveEnabled && (
            <Button
              type="button"
              size="sm"
              variant={isDefaultHarness ? "secondary" : "ghost"}
              disabled={isDefaultHarness}
              onClick={() => {
                onSelectDefaultHarness(harness.id);
              }}
            >
              {isDefaultHarness ? "默认新建工具" : "设为默认工具"}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-settings-action={probeGesture}
            disabled={disconnected || probing}
            onClick={() => void handleProbe()}
          >
            <span className={probing ? "harnessProbeSpin" : undefined} aria-hidden="true">
              <Icon name="rotate-cw" size="xs" />
            </span>
            重新检查
          </Button>
          <Switch
            aria-label={`启用 ${harness.name}`}
            data-settings-action={toolGesture}
            checked={effectiveEnabled}
            disabled={disconnected}
            onCheckedChange={(checked) => void toggleHarnessEnabled(checked)}
          />
        </div>
      </div>

      <h4>状态</h4>
      <div className="formGroup">
        <div className="row harnessStatusRow" data-setting-id="harness-status">
          <div className="harnessRowText">
            <div className="harnessStatusHeadline">
              <span className={`harnessStatusBadge is-${statusTone}`}>{statusLabel}</span>
              {accountSummary && (
                <span className="harnessAccountSummary" data-harness-account="true">
                  {accountSummary}
                </span>
              )}
            </div>
            {effectiveEnabled && harness.unavailable && harness.installHint && (
              <small>安装完成后点击「重新检查」</small>
            )}
            {effectiveEnabled &&
              harness.unavailable &&
              !harness.installHint &&
              harness.statusMessage && <small>{harness.statusMessage}</small>}
            {effectiveEnabled && !harness.unavailable && !accountSummary && !isApiKeyOverride && (
              <small>已就绪，可用于新建或恢复会话</small>
            )}
            {isApiKeyOverride && (
              <small data-cursor-api-key-override="true">
                当前通过 <code>CURSOR_API_KEY</code> 认证，已覆盖浏览器登录
              </small>
            )}
            {authLogin && (
              <small role="status" data-cursor-auth-pending="true">
                正在等待浏览器完成授权…
              </small>
            )}
            {remote && (
              <small>
                当前正在查看远程设备，可在此管理 Grok Build 登录，其余配置请在对应本机修改
              </small>
            )}
            {!effectiveEnabled && <small>已停用，启用后可用于新建或恢复会话</small>}
          </div>
          {effectiveEnabled && !harness.unavailable && (
            <span className="harnessMetaStat">{totalModelsCount} 个模型</span>
          )}
          {supportsBrowserOAuth && onHarnessAuth && (
            <div className="dailySettingsActions" data-cursor-auth-controls="true">
              {isApiKeyOverride ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-cursor-auth-action="start"
                  disabled
                  title="当前已配置 CURSOR_API_KEY，浏览器登录不可用"
                >
                  登录 Grok Build
                </Button>
              ) : authLogin ? (
                <>
                  {authLogin.authorizationUrl && onOpenAuthUrl && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        if (authLogin.authorizationUrl) {
                          onOpenAuthUrl(authLogin.authorizationUrl);
                        }
                      }}
                    >
                      打开登录页
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-cursor-auth-action="cancel"
                    data-settings-action={authCancelGesture}
                    disabled={authDisconnected}
                    onClick={() => void handleCancelOAuth()}
                  >
                    取消登录
                  </Button>
                </>
              ) : isOAuthAuthenticated ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-cursor-auth-action="logout"
                  data-settings-action={authLogoutGesture}
                  disabled={authDisconnected || authPending}
                  onClick={() => void handleLogoutOAuth()}
                >
                  退出登录
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  data-cursor-auth-action="start"
                  data-settings-action={authStartGesture}
                  disabled={authDisconnected || authPending}
                  onClick={() => void handleStartOAuth()}
                >
                  登录 Grok Build
                </Button>
              )}
            </div>
          )}
          {(() => {
            if (!onRunTerminalAction || !effectiveEnabled || !harness.unavailable) return null;
            const actions = HARNESS_TERMINAL_ACTIONS[harnessId] ?? [];
            const visibleActions =
              harness.status === "not_installed"
                ? actions.filter((item) => item.intent.action !== "login")
                : harness.status === "not_authenticated"
                  ? actions.filter((item) => item.intent.action === "login")
                  : harness.resolvedCliPath
                    ? actions.filter((item) => item.intent.action !== "install")
                    : actions.filter((item) => item.intent.action !== "login");
            if (visibleActions.length === 0) return null;
            return (
              <div className="dailySettingsActions">
                {visibleActions.map((item) => (
                  <Button
                    key={item.intent.action}
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onRunTerminalAction(item.intent)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            );
          })()}
        </div>

        <div className="row harnessFieldRow" data-setting-id="harness-display-name">
          <div className="harnessRowText">
            <label htmlFor={`harness-name-${harness.id}`}>显示名称</label>
            <small>在设置与模型选择器中展示的名称，留空则恢复默认</small>
          </div>
          <div className="harnessFieldControl">
            <Input
              id={`harness-name-${harness.id}`}
              data-settings-action={toolGesture}
              data-escape-clears={displayName !== persistedDisplayName ? "true" : undefined}
              placeholder={defaultDisplayName}
              value={displayName}
              disabled={disconnected}
              onChange={(e) => setDisplayName(e.target.value)}
              onBlur={() => void saveDisplayName()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void saveDisplayName();
                  e.currentTarget.blur();
                } else if (e.key === "Escape" && displayName !== persistedDisplayName) {
                  e.preventDefault();
                  e.stopPropagation();
                  setDisplayName(persistedDisplayName);
                }
              }}
            />
          </div>
        </div>
      </div>

      {requiresCliPath && (
        <>
          <h4>运行环境</h4>
          <div className="formGroup" data-setting-id="harness-runtime">
            <div className="row harnessFieldRow">
              <div className="harnessRowText">
                <label htmlFor={`harness-cli-${harness.id}`}>可执行文件路径</label>
                <small>
                  {harness.resolvedCliPath
                    ? `当前路径：${harness.resolvedCliPath}`
                    : "留空则自动从系统 PATH 中查找"}
                </small>
              </div>
              <div className="harnessFieldControl">
                <Input
                  id={`harness-cli-${harness.id}`}
                  data-settings-action={toolGesture}
                  data-escape-clears={cliPath !== persistedCliPath ? "true" : undefined}
                  placeholder={runtimeMeta.cliPlaceholder}
                  value={cliPath}
                  disabled={disconnected}
                  onChange={(e) => setCliPath(e.target.value)}
                  onBlur={() => void saveRuntime()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void saveRuntime();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape" && cliPath !== persistedCliPath) {
                      e.preventDefault();
                      e.stopPropagation();
                      setCliPath(persistedCliPath);
                    }
                  }}
                />
              </div>
            </div>

            {runtimeMeta.home && (
              <div className="row harnessFieldRow" data-harness-home-field="true">
                <div className="harnessRowText">
                  <label htmlFor={`harness-home-${harness.id}`}>{runtimeMeta.home.label}</label>
                  <small>
                    {runtimeMeta.home.description}
                    {harness.detectedHomeDir ? ` · 当前：${harness.detectedHomeDir}` : ""}
                  </small>
                </div>
                <div className="harnessFieldControl">
                  <Input
                    id={`harness-home-${harness.id}`}
                    data-settings-action={toolGesture}
                    placeholder={runtimeMeta.home.placeholder}
                    value={homeDir}
                    disabled={disconnected}
                    onChange={(e) => setHomeDir(e.target.value)}
                    onBlur={() => void saveRuntime()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void saveRuntime();
                        e.currentTarget.blur();
                      } else if (e.key === "Escape") {
                        setHomeDir(persistedHomeDir);
                        e.currentTarget.blur();
                      }
                    }}
                  />
                </div>
              </div>
            )}

            <div className="row harnessFieldRow">
              <div className="harnessRowText">
                <label htmlFor={`harness-args-${harness.id}`}>启动参数</label>
                <small>{runtimeMeta.argsDescription}</small>
              </div>
              <div className="harnessFieldControl">
                <Input
                  id={`harness-args-${harness.id}`}
                  data-settings-action={toolGesture}
                  placeholder={runtimeMeta.argsPlaceholder}
                  value={cliArgs}
                  disabled={disconnected}
                  onChange={(e) => setCliArgs(e.target.value)}
                  onBlur={() => void saveRuntime()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void saveRuntime();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                      setCliArgs(persistedCliArgs);
                      e.currentTarget.blur();
                    }
                  }}
                />
              </div>
            </div>
          </div>
        </>
      )}

      <h4>环境变量</h4>
      <div className="formGroup" data-setting-id="harness-env">
        <div className="row harnessEnvHeaderRow">
          <div className="harnessRowText">
            <span>自定义变量</span>
            <small>
              {harnessId === "cursor"
                ? "启动 Grok Build 时注入的环境变量（例如 CURSOR_API_KEY、CURSOR_API_ENDPOINT）"
                : "启动此智能体时注入的 API Key、基础 URL 与其他 CLI 环境变量"}
            </small>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disconnected}
            onClick={() => {
              const id = `new-${envCounter}`;
              setEnvCounter((c) => c + 1);
              setEnvRows((prev) => [...prev, { rowId: id, key: "", value: "" }]);
            }}
          >
            <Icon name="plus" size="xs" />
            添加变量
          </Button>
        </div>

        {envRows.some((row) => row.key.trim() && !ENV_KEY_PATTERN.test(row.key.trim())) && (
          <small role="alert">变量名只能包含字母、数字和下划线，且不能以数字开头</small>
        )}
        {envRows.map((row) => {
          const trimmedKey = row.key.trim();
          const rowKeyInvalid = trimmedKey.length > 0 && !ENV_KEY_PATTERN.test(trimmedKey);
          const handleEnvInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
            const rowEl = e.currentTarget.closest("[data-harness-env-row]");
            if (rowEl?.contains(e.relatedTarget as Node | null)) return;
            void saveEnvVars();
          };
          return (
            <div key={row.rowId} className="row harnessEnvRow" data-harness-env-row="true">
              <Input
                aria-label="变量名"
                className="harnessEnvKeyInput"
                data-settings-action={toolGesture}
                invalid={rowKeyInvalid}
                placeholder="变量名（如 OPENAI_BASE_URL）"
                value={row.key}
                disabled={disconnected}
                onChange={(e) =>
                  setEnvRows((prev) =>
                    prev.map((item) =>
                      item.rowId === row.rowId ? { ...item, key: e.target.value } : item,
                    ),
                  )
                }
                onBlur={handleEnvInputBlur}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void saveEnvVars();
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    setEnvRows(envRowsFromRecord(config?.env));
                    e.currentTarget.blur();
                  }
                }}
              />
              <span className="harnessEnvEquals" aria-hidden="true">
                =
              </span>
              <Input
                aria-label="变量值"
                className="harnessEnvValInput"
                data-settings-action={toolGesture}
                placeholder="变量值"
                value={row.value}
                disabled={disconnected}
                onChange={(e) =>
                  setEnvRows((prev) =>
                    prev.map((item) =>
                      item.rowId === row.rowId ? { ...item, value: e.target.value } : item,
                    ),
                  )
                }
                onBlur={handleEnvInputBlur}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void saveEnvVars();
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    setEnvRows(envRowsFromRecord(config?.env));
                    e.currentTarget.blur();
                  }
                }}
              />
              <Button
                type="button"
                size="md"
                shape="square"
                variant="ghost"
                aria-label={`删除变量 ${row.key || "未命名"}`}
                data-settings-action={toolGesture}
                disabled={disconnected}
                onClick={() => {
                  const nextRows = envRows.filter((item) => item.rowId !== row.rowId);
                  setEnvRows(nextRows);
                  void saveEnvVars(nextRows);
                }}
              >
                <Icon name="trash" size="xs" />
              </Button>
            </div>
          );
        })}
      </div>

      <h4>模型</h4>
      <div className="formGroup" data-setting-id="harness-models">
        {(thinkingLevels.length > 0 || effectiveThinking) && (
          <div className="field" data-setting-id="harness-thinking">
            <span>
              默认思考深度
              <small>新建会话或切换至此工具时默认使用的思考深度</small>
            </span>
            <Select.Root
              value={effectiveThinking || "__default__"}
              disabled={disconnected}
              onValueChange={(nextValue) => {
                const next = nextValue === "__default__" ? "" : nextValue;
                if (effectiveThinking === next) return;
                const prev = optimisticThinking;
                setOptimisticThinking({ baseline: persistedThinking, value: next });
                void commitPatch(
                  { harnessId, defaultThinkingLevel: next },
                  {
                    onFail: () => setOptimisticThinking(prev),
                  },
                );
              }}
            >
              <Select.Trigger aria-label="默认思考深度" data-settings-action={toolGesture}>
                <Select.Value />
                <Select.Icon />
              </Select.Trigger>
              <Select.Content align="end">
                <Select.Item value="__default__">默认</Select.Item>
                {thinkingLevels.map((level) => (
                  <Select.Item key={level.value} value={level.value}>
                    {thinkingLevelName(level.value, level.label)}
                  </Select.Item>
                ))}
                {effectiveThinking &&
                  !thinkingLevels.some((level) => level.value === effectiveThinking) && (
                    <Select.Item value={effectiveThinking}>
                      {thinkingLevelName(effectiveThinking, effectiveThinking)}
                    </Select.Item>
                  )}
              </Select.Content>
            </Select.Root>
          </div>
        )}
        <div className="row harnessModelToolbar">
          <div className="harnessModelSearch">
            <Input
              aria-label="筛选模型"
              placeholder="筛选模型"
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
            />
          </div>
          <div className="harnessModelToolbarRight">
            {totalModelsCount > 0 && (
              <>
                <Button
                  type="button"
                  size="md"
                  variant="ghost"
                  data-settings-action={toolGesture}
                  disabled={disconnected}
                  onClick={() => void toggleAllModels()}
                >
                  {allHidden ? "全部启用" : "全部停用"}
                </Button>
                <span className="harnessMetaStat" data-harness-model-summary="true">
                  {totalModelsCount} 个模型
                  {totalHiddenCount > 0 ? ` · ${totalHiddenCount} 已隐藏` : ""}
                </span>
              </>
            )}
            <Button
              type="button"
              size="md"
              variant="ghost"
              disabled={disconnected}
              onClick={() => setAddingModel((prev) => !prev)}
            >
              <Icon name="plus" size="xs" />
              添加自定义模型
            </Button>
          </div>
        </div>

        {addingModel && duplicateModel && (
          <small role="alert">模型 {newModelId.trim()} 已在列表中</small>
        )}
        {addingModel && (
          <div className="row harnessAddModelRow" data-harness-add-model="true">
            <Input
              aria-label="自定义模型 ID"
              data-settings-action={toolGesture}
              placeholder="模型 ID（必填）"
              value={newModelId}
              invalid={duplicateModel}
              disabled={disconnected}
              onChange={(e) => setNewModelId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && newModelId.trim()) {
                  e.preventDefault();
                  void addCustomModel();
                } else if (e.key === "Escape") {
                  setAddingModel(false);
                  setNewModelId("");
                  setNewModelName("");
                }
              }}
            />
            <Input
              aria-label="自定义模型显示名称"
              data-settings-action={toolGesture}
              placeholder="显示名称（可选）"
              value={newModelName}
              disabled={disconnected}
              onChange={(e) => setNewModelName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && newModelId.trim()) {
                  e.preventDefault();
                  void addCustomModel();
                } else if (e.key === "Escape") {
                  setAddingModel(false);
                  setNewModelId("");
                  setNewModelName("");
                }
              }}
            />
            <Button
              type="button"
              size="md"
              variant="primary"
              data-settings-action={toolGesture}
              disabled={disconnected || duplicateModel || !newModelId.trim()}
              onClick={() => void addCustomModel()}
            >
              添加
            </Button>
            <Button
              type="button"
              size="md"
              variant="ghost"
              onClick={() => {
                setAddingModel(false);
                setNewModelId("");
                setNewModelName("");
              }}
            >
              取消
            </Button>
          </div>
        )}

        {totalModelsCount === 0 && !addingModel && (
          <p className="harnessEmptyModels">
            尚未发现可用模型，可点击上方「重新检查」或「添加自定义模型」
          </p>
        )}

        {totalModelsCount > 0 && filteredModels.length === 0 && (
          <p className="harnessEmptyModels">没有匹配「{modelFilter.trim()}」的模型</p>
        )}

        {visibleModels.map((m) => {
          const isDefault = effectiveDefaultModel === m.id;
          const isCustom = Boolean(m.custom || customModelIds.has(m.id));
          return (
            <div key={m.id} className="row harnessModelRow" data-harness-model-id={m.id}>
              <button
                type="button"
                className={`harnessDefaultBtn${isDefault ? " isActive" : ""}`}
                aria-pressed={isDefault}
                aria-label={isDefault ? `${m.name}（当前默认模型）` : `将 ${m.name} 设为默认模型`}
                title={isDefault ? "当前默认模型" : "设为默认模型"}
                data-settings-action={toolGesture}
                disabled={disconnected || isDefault}
                onClick={() => void selectDefaultModel(m.id)}
              >
                <Icon name="pin" size="xs" />
              </button>
              <div className="harnessModelMeta">
                <span className="harnessModelName">{m.name}</span>
                {m.name !== m.id && <code className="harnessModelId">{m.id}</code>}
                {isDefault && <span className="harnessModelTag isDefault">默认</span>}
                {isCustom && <span className="harnessModelTag">自定义</span>}
              </div>
              <div className="harnessModelActions">
                {isCustom && (
                  <Button
                    type="button"
                    size="sm"
                    shape="square"
                    variant="ghost"
                    aria-label={`移除自定义模型 ${m.name}`}
                    data-settings-action={toolGesture}
                    disabled={disconnected}
                    onClick={() => void removeCustomModel(m.id)}
                  >
                    <Icon name="trash" size="xs" />
                  </Button>
                )}
                <Switch
                  aria-label={`在选择器中显示 ${m.name}`}
                  data-settings-action={toolGesture}
                  checked={true}
                  disabled={disconnected}
                  onCheckedChange={(checked) => void toggleModelVisible(m.id, checked)}
                />
              </div>
            </div>
          );
        })}

        {hiddenModels.length > 0 && (
          <>
            <div className="harnessHiddenGroupLabel" data-harness-hidden-group="true">
              已在选择器中隐藏
            </div>
            {hiddenModels.map((m) => {
              const isCustom = Boolean(m.custom || customModelIds.has(m.id));
              return (
                <div
                  key={m.id}
                  className="row harnessModelRow isHidden"
                  data-harness-model-id={m.id}
                  data-harness-model-hidden="true"
                >
                  <button
                    type="button"
                    className="harnessDefaultBtn"
                    aria-pressed={false}
                    aria-label={`将 ${m.name} 设为默认模型并显示`}
                    title="设为默认模型"
                    data-settings-action={toolGesture}
                    disabled={disconnected}
                    onClick={() => void selectDefaultModel(m.id)}
                  >
                    <Icon name="pin" size="xs" />
                  </button>
                  <div className="harnessModelMeta">
                    <span className="harnessModelName">{m.name}</span>
                    {m.name !== m.id && <code className="harnessModelId">{m.id}</code>}
                    {isCustom && <span className="harnessModelTag">自定义</span>}
                  </div>
                  <div className="harnessModelActions">
                    {isCustom && (
                      <Button
                        type="button"
                        size="sm"
                        shape="square"
                        variant="ghost"
                        aria-label={`移除自定义模型 ${m.name}`}
                        data-settings-action={toolGesture}
                        disabled={disconnected}
                        onClick={() => void removeCustomModel(m.id)}
                      >
                        <Icon name="trash" size="xs" />
                      </Button>
                    )}
                    <Switch
                      aria-label={`在选择器中显示 ${m.name}`}
                      data-settings-action={toolGesture}
                      checked={false}
                      disabled={disconnected}
                      onCheckedChange={(checked) => void toggleModelVisible(m.id, checked)}
                    />
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
