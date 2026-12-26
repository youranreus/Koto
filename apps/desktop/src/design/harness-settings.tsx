import { Button, DropdownMenu, Icon, Input, Select, Switch } from "@koto/design";
import type { HarnessConfigPatch, HarnessConfigRecord, HarnessId } from "@koto/protocol";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { copyFailure, copyText } from "../clipboard.ts";
import { HARNESS_TERMINAL_ACTIONS } from "../desktop/system-controller.ts";
import type { LocalView } from "../onboarding-types.ts";
import { thinkingLevelName } from "../session-options.tsx";
import {
  type HarnessAuthSettingsRequest,
  type SettingsResult,
  settingsGesture,
} from "../settings-access.ts";
import type { SystemIntent } from "../system-types.ts";
import { useOrderedHarnesses } from "./harness-order.ts";
import { HarnessTabs } from "./harness-tabs.tsx";
import { type PickToolPath, ToolPathField } from "./tool-path-field.tsx";
import { useHarnessOAuth } from "./use-harness-oauth.ts";
import { DelayedStatus } from "./waiting.tsx";

export type HarnessCatalogViewItem = LocalView["harnesses"][number];

const HIDDEN_HARNESS_IDS = new Set<string>(["acp"]);

export interface HarnessToastMessage {
  readonly message: string;
  readonly tone?: "default" | "danger" | undefined;
}

interface HarnessHomeMeta {
  readonly label: string;

  readonly placeholder: string;
}

interface HarnessRuntimeMeta {
  readonly cliPlaceholder: string;
  readonly argsPlaceholder: string;
  readonly home?: HarnessHomeMeta;
}

const HARNESS_RUNTIME_META: Readonly<Record<HarnessId, HarnessRuntimeMeta>> = {
  codex: {
    cliPlaceholder: "codex",
    argsPlaceholder: "例如 --profile work",
    home: {
      label: "Codex 主目录",

      placeholder: "~/.codex",
    },
  },
  claude: {
    cliPlaceholder: "claude",
    argsPlaceholder: "例如 --verbose",
    home: {
      label: "Claude Code 配置目录",

      placeholder: "~/.claude",
    },
  },
  antigravity: {
    cliPlaceholder: "agy",
    argsPlaceholder: "例如 --no-server",
  },
  cursor: {
    cliPlaceholder: "",
    argsPlaceholder: "",
  },
  acp: {
    cliPlaceholder: "例如 /usr/local/bin/cursor-agent",
    argsPlaceholder: "例如 acp",
  },
};

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function sensitiveVariable(name: string) {
  return /key|secret|token|passw(?:or)?d|credential|authorization|cookie|private|bearer/i.test(
    name,
  );
}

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

function duplicateEnvKey(rows: readonly EnvRow[]) {
  const keys = rows.map((row) => row.key.trim()).filter(Boolean);
  return new Set(keys).size !== keys.length;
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
  return parts.join(" · ");
}

export type HarnessAuthAction =
  | { readonly action: "start"; readonly harnessId: HarnessId }
  | { readonly action: "poll"; readonly harnessId: HarnessId; readonly loginId: string }
  | { readonly action: "cancel"; readonly harnessId: HarnessId; readonly loginId?: string }
  | { readonly action: "logout"; readonly harnessId: HarnessId };

export interface HarnessSettingsPanelProps {
  readonly catalogStatus?: LocalView["catalogStatus"];
  readonly harnesses: readonly HarnessCatalogViewItem[];
  readonly configs?: readonly HarnessConfigRecord[] | undefined;
  readonly targetKey?: string | undefined;
  readonly connected: boolean;
  readonly remote?: boolean | undefined;
  readonly defaultHarnessId?: string | undefined;
  readonly onSelectDefaultHarness: (harnessId: string) => void;
  readonly onLoadConfigs?: () => Promise<void>;
  readonly onPickPath?: PickToolPath | undefined;
  readonly localHome?: string | undefined;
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
  catalogStatus,
  harnesses,
  configs,
  targetKey,
  connected,
  remote,
  defaultHarnessId,
  onSelectDefaultHarness,
  onLoadConfigs,
  onPickPath,
  localHome,
  onSaveTool,
  onProbe,
  onHarnessAuth,
  onOpenAuthUrl,
  onRefreshAfterAuth,
  onRunTerminalAction,
  onToast,
}: HarnessSettingsPanelProps) {
  const ordered = useOrderedHarnesses(harnesses).filter((h) => !HIDDEN_HARNESS_IDS.has(h.id));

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

  const [retrying, setRetrying] = useState(false);
  if (!active) {
    return (
      <div className="appearance">
        <h3>编码工具</h3>
        <div className="formGroup">
          {!connected ? (
            <p>设备离线，连接后可查看编码工具</p>
          ) : catalogStatus === "loading" ? (
            <DelayedStatus>正在加载编码工具…</DelayedStatus>
          ) : (
            <div className="row" data-setting-id="harness-status">
              <span>
                {catalogStatus === "failed" ? "无法加载编码工具" : "尚未发现可用的编码工具"}
              </span>
              {targetKey && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={retrying}
                  data-settings-action={settingsGesture({ kind: "probe", targetKey })}
                  onClick={async () => {
                    setRetrying(true);
                    const ok = await onProbe().catch(() => false);
                    setRetrying(false);
                    onToast?.(
                      ok
                        ? { message: "已重新检查编码工具" }
                        : { message: "无法检查编码工具，请稍后重试", tone: "danger" },
                    );
                  }}
                >
                  重新检查
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="appearance harnessSettingsRoot">
      <HarnessTabs
        items={ordered}
        activeId={active.id}
        select={setSelectedId}
        onSaveError={() => onToast?.({ message: "无法保存工具顺序，请重试。", tone: "danger" })}
      />

      <HarnessDetailSection
        key={JSON.stringify([targetKey, active.id])}
        harness={active}
        config={activeConfig}
        targetKey={targetKey}
        connected={connected}
        remote={remote}
        isDefaultHarness={defaultHarnessId === active.id}
        onSelectDefaultHarness={onSelectDefaultHarness}
        localHome={localHome}
        onPickPath={onPickPath}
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
  readonly onPickPath?: PickToolPath | undefined;
  readonly localHome?: string | undefined;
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
  onPickPath,
  localHome,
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
    harness.status !== "not_authenticated" &&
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

  const [cliArgs, setCliArgs] = useState(persistedCliArgs);

  const [envRows, setEnvRows] = useState<EnvRow[]>(() => envRowsFromRecord(config?.env));
  const [envCounter, setEnvCounter] = useState(1);
  const envGroup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (envCounter > 1) document.getElementById(`env-${harness.id}-new-${envCounter - 1}`)?.focus();
  }, [envCounter, harness.id]);

  const [revealed, setRevealed] = useState<string>();
  useEffect(() => {
    if (!revealed) return;
    const hide = () => setRevealed(undefined);
    const timer = window.setTimeout(hide, 10000);
    window.addEventListener("blur", hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", hide);
    };
  }, [revealed]);
  const [modelScope, setModelScope] = useState("all");
  const [modelFilter, setModelFilter] = useState("");
  const [addingModel, setAddingModel] = useState(false);
  const [newModelId, setNewModelId] = useState("");
  const [newModelName, setNewModelName] = useState("");
  const [probing, setProbing] = useState(false);

  const {
    authLogin,
    authPending,
    authError,
    start: handleStartOAuth,
    cancel: handleCancelOAuth,
    logout: handleLogoutOAuth,
  } = useHarnessOAuth({
    harnessId,
    connected,
    disabled: isApiKeyOverride,
    onAuth: onHarnessAuth,
    onCompleted: onRefreshAfterAuth,
    onLoggedOut: onRefreshAfterAuth,
    onToast,
  });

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
  const lastSubmittedRuntimeRef = useRef(persistedCliArgs);
  const lastSubmittedEnvRef = useRef<string>(recordEnvSignature(config?.env));

  useEffect(() => {
    setDisplayName(persistedDisplayName);
    lastSubmittedDisplayNameRef.current = persistedDisplayName;
  }, [persistedDisplayName]);

  useEffect(() => {
    setCliArgs(persistedCliArgs);
    lastSubmittedRuntimeRef.current = persistedCliArgs;
  }, [persistedCliArgs]);

  const syncedEnv = useRef(recordEnvSignature(config?.env));
  useEffect(() => {
    const signature = recordEnvSignature(config?.env);
    if (syncedEnv.current === signature) return;
    syncedEnv.current = signature;
    setRevealed(undefined);
    setEnvRows(envRowsFromRecord(config?.env));
    lastSubmittedEnvRef.current = signature;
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

  const visibleModels =
    modelScope === "hidden" ? [] : filteredModels.filter((m) => !hiddenSet.has(m.id));
  const hiddenModels =
    modelScope === "visible" ? [] : filteredModels.filter((m) => hiddenSet.has(m.id));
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

  async function saveArguments() {
    const args = cliArgs.trim();
    if (disconnected || args === persistedCliArgs || args === lastSubmittedRuntimeRef.current)
      return;
    lastSubmittedRuntimeRef.current = args;
    await commitPatch(
      { harnessId, cliArgs: parseCliArgsInput(args) },
      {
        message: "启动参数已更新",
        onFail: () => {
          lastSubmittedRuntimeRef.current = persistedCliArgs;
        },
      },
    );
  }

  function copy(value: string) {
    void copyText(value).then(
      () => onToast?.({ message: "已复制" }),
      () => onToast?.({ message: copyFailure, tone: "danger" }),
    );
  }

  const pathProps = {
    disabled: disconnected,
    gesture: toolGesture,
    targetKey,
    home: localHome,
    pick: onPickPath,
    copy,
    onPickError: () => onToast?.({ message: "无法打开路径选择窗口，请重试。", tone: "danger" }),
  };

  async function saveEnvVars(rowsToSave: readonly EnvRow[] = envRows) {
    if (disconnected) return;
    const invalid = rowsToSave.find((row) => {
      const trimmed = row.key.trim();
      return trimmed.length > 0 && !ENV_KEY_PATTERN.test(trimmed);
    });
    if (invalid || duplicateEnvKey(rowsToSave)) return;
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

  async function setAllModelsVisible(visible: boolean) {
    if (disconnected || totalModelsCount === 0) return;
    const prev = optimisticHidden;
    const nextHidden = visible ? [] : harness.models.map((m) => m.id);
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
      const ok = await onProbe().catch(() => false);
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
          <h3>{harness.name}</h3>
          {versionBadge && (
            <span className="harnessVersionPill" data-harness-version={harness.version}>
              {versionBadge}
            </span>
          )}
          {isDefaultHarness && <span className="harnessModelTag isDefault">默认</span>}
        </div>
        <div className="harnessHeaderActions" data-setting-id="harness-default-tool">
          {!isDefaultHarness && !harness.unavailable && effectiveEnabled && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onSelectDefaultHarness(harness.id)}
            >
              设为默认工具
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            shape="square"
            title="重新检查"
            aria-label="重新检查"
            data-settings-action={probeGesture}
            disabled={disconnected || probing}
            onClick={() => void handleProbe()}
          >
            <span className={probing ? "harnessProbeSpin" : undefined} aria-hidden="true">
              <Icon name="rotate-cw" />
            </span>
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

      <div className="formGroup harnessConnection">
        <div className="row harnessStatusRow" data-setting-id="harness-status">
          <div className="harnessRowText">
            <div className="harnessStatusHeadline">
              <span className={`harnessStatusBadge is-${statusTone}`}>{statusLabel}</span>
              {effectiveEnabled && !isApiKeyOverride && !harness.unavailable && accountSummary && (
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
            {effectiveEnabled && isApiKeyOverride && (
              <small data-cursor-api-key-override="true">使用 API Key 认证</small>
            )}
            {authLogin && (
              <small role="status" data-cursor-auth-pending="true">
                正在等待浏览器完成授权…
              </small>
            )}
            {authError &&
              !authLogin &&
              !isOAuthAuthenticated &&
              authError !== harness.statusMessage && (
                <small role="alert" data-cursor-auth-error="true">
                  {authError}
                </small>
              )}
            {remote && (
              <small>
                {supportsBrowserOAuth && !isApiKeyOverride
                  ? "可在这里管理登录，其他设置请在远程设备上修改。"
                  : "请在远程设备上修改配置。"}
              </small>
            )}
            {!effectiveEnabled && <small>已停用，启用后可用于新建或恢复会话</small>}
          </div>
          {isApiKeyOverride &&
            effectiveEnabled &&
            !remote &&
            envRows.some((row) => row.key.trim() === "CURSOR_API_KEY") && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  const group = envGroup.current;
                  group?.scrollIntoView({ block: "center" });
                  const input = group?.querySelector<HTMLElement>(
                    "[data-api-key] input.harnessEnvValInput",
                  );
                  (input ?? group?.querySelector<HTMLElement>("[data-add-env]"))?.focus({
                    preventScroll: true,
                  });
                }}
              >
                管理密钥
              </Button>
            )}
          {supportsBrowserOAuth &&
            onHarnessAuth &&
            !isApiKeyOverride &&
            effectiveEnabled &&
            harness.status !== "not_installed" && (
              <div className="dailySettingsActions" data-cursor-auth-controls="true">
                {authLogin ? (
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
            if (remote || !onRunTerminalAction || !effectiveEnabled || !harness.unavailable)
              return null;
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
      </div>
      <h4>基本设置</h4>
      <div className="formGroup">
        <div className="row harnessFieldRow" data-setting-id="harness-display-name">
          <div className="harnessRowText">
            <label htmlFor={`harness-name-${harness.id}`}>显示名称</label>
            <small>留空时使用工具原名</small>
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
            <ToolPathField
              {...pathProps}
              id={`harness-cli-${harness.id}`}
              label="可执行文件路径"
              field="cliPath"
              saved={persistedCliPath}
              detected={harness.resolvedCliPath}
              placeholder={runtimeMeta.cliPlaceholder}
              save={(cliPath) =>
                commitPatch({ harnessId, cliPath }, { message: "可执行文件路径已更新" })
              }
            />
            {runtimeMeta.home && (
              <ToolPathField
                {...pathProps}
                id={`harness-home-${harness.id}`}
                label={runtimeMeta.home.label}
                field="homeDir"
                saved={persistedHomeDir}
                detected={harness.detectedHomeDir}
                placeholder={runtimeMeta.home.placeholder}
                save={(homeDir) =>
                  commitPatch({ harnessId, homeDir }, { message: "配置目录已更新" })
                }
              />
            )}
            <div className="row harnessFieldRow">
              <div className="harnessRowText">
                <label htmlFor={`harness-args-${harness.id}`}>启动参数</label>
              </div>
              <div className="harnessFieldControl">
                <Input
                  id={`harness-args-${harness.id}`}
                  data-settings-action={toolGesture}
                  data-escape-clears={cliArgs !== persistedCliArgs ? "true" : undefined}
                  placeholder={runtimeMeta.argsPlaceholder}
                  value={cliArgs}
                  disabled={disconnected}
                  onChange={(e) => setCliArgs(e.target.value)}
                  onBlur={() => void saveArguments()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void saveArguments();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape" && cliArgs !== persistedCliArgs) {
                      e.preventDefault();
                      e.stopPropagation();
                      setCliArgs(persistedCliArgs);
                    }
                  }}
                />
              </div>
            </div>
          </div>
        </>
      )}

      <div ref={envGroup} data-setting-id="harness-env">
        <div className="harnessGroupHeading">
          <h4>环境变量</h4>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-add-env=""
            disabled={disconnected}
            onClick={() => {
              const id = `new-${envCounter}`;
              setEnvCounter((c) => c + 1);
              setEnvRows((prev) => [...prev, { rowId: id, key: "", value: "" }]);
            }}
          >
            <Icon name="plus" size="sm" />
            添加变量
          </Button>
        </div>

        {duplicateEnvKey(envRows) && <small role="alert">变量名不能重复</small>}
        {envRows.some((row) => row.key.trim() && !ENV_KEY_PATTERN.test(row.key.trim())) && (
          <small role="alert">变量名只能包含字母、数字和下划线，且不能以数字开头</small>
        )}
        {envRows.length > 0 && (
          <div className="formGroup">
            {envRows.map((row) => {
              const trimmedKey = row.key.trim();
              const sensitive =
                !trimmedKey || sensitiveVariable(trimmedKey) || sensitiveVariable(row.rowId);
              const showing = revealed === row.rowId;
              const rowKeyInvalid = trimmedKey.length > 0 && !ENV_KEY_PATTERN.test(trimmedKey);
              const handleEnvInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
                const rowEl = e.currentTarget.closest("[data-harness-env-row]");
                if (e.relatedTarget instanceof HTMLInputElement && rowEl?.contains(e.relatedTarget))
                  return;
                void saveEnvVars();
              };
              return (
                <div
                  key={row.rowId}
                  className="row harnessEnvRow"
                  data-harness-env-row="true"
                  data-api-key={trimmedKey === "CURSOR_API_KEY" || undefined}
                >
                  <Input
                    id={`env-${harness.id}-${row.rowId}`}
                    aria-label="变量名"
                    className="harnessEnvKeyInput"
                    data-settings-action={toolGesture}
                    invalid={rowKeyInvalid}
                    placeholder={harnessId === "cursor" ? "例如 CURSOR_API_KEY" : "变量名"}
                    value={row.key}
                    disabled={disconnected}
                    onChange={(e) =>
                      setEnvRows((prev) =>
                        prev.map((item) =>
                          item.rowId === row.rowId ? { ...item, key: e.target.value } : item,
                        ),
                      )
                    }
                    data-escape-clears="true"
                    onBlur={handleEnvInputBlur}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void saveEnvVars();
                        e.currentTarget.blur();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setRevealed(undefined);
                        setEnvRows(envRowsFromRecord(config?.env));
                      }
                    }}
                  />
                  <span className="harnessEnvEquals" aria-hidden="true">
                    =
                  </span>
                  <Input
                    aria-label="变量值"
                    type={sensitive && !showing ? "password" : "text"}
                    autoComplete="off"
                    spellCheck={false}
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
                    data-escape-clears="true"
                    onBlur={handleEnvInputBlur}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void saveEnvVars();
                        e.currentTarget.blur();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setRevealed(undefined);
                        setEnvRows(envRowsFromRecord(config?.env));
                      }
                    }}
                  />
                  <div className="harnessVariableActions">
                    {sensitive && (
                      <Button
                        type="button"
                        size="sm"
                        shape="square"
                        variant="ghost"
                        title={showing ? "隐藏变量值" : "显示 10 秒"}
                        aria-label={showing ? "隐藏变量值" : "显示变量值"}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setRevealed(showing ? undefined : row.rowId)}
                      >
                        <Icon name={showing ? "eye-off" : "eye"} />
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      shape="square"
                      variant="ghost"
                      title="复制变量值"
                      aria-label="复制变量值"
                      onMouseDown={(e) => e.preventDefault()}
                      disabled={!row.value}
                      onClick={() => copy(row.value)}
                    >
                      <Icon name="copy" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      shape="square"
                      variant="ghost"
                      onMouseDown={(e) => e.preventDefault()}
                      aria-label={`删除变量 ${row.key || "未命名"}`}
                      data-settings-action={toolGesture}
                      disabled={disconnected}
                      onClick={() => {
                        const nextRows = envRows.filter((item) => item.rowId !== row.rowId);
                        setEnvRows(nextRows);
                        void saveEnvVars(nextRows);
                      }}
                    >
                      <Icon name="trash" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="harnessGroupHeading">
        <h4>模型</h4>
        <span className="harnessMetaStat" data-harness-model-summary="true">
          已启用 {totalModelsCount - totalHiddenCount} 个，共 {totalModelsCount} 个
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disconnected}
          onClick={() => setAddingModel(!addingModel)}
        >
          <Icon name="plus" size="sm" />
          添加自定义模型
        </Button>
      </div>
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
              <Select.Content align="end" className="settingsSelectMenu">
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
              placeholder="搜索模型名称或 ID"
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
            />
          </div>
          <Select.Root value={modelScope} onValueChange={setModelScope}>
            <Select.Trigger aria-label="模型显示范围">
              <Select.Value />
              <Select.Icon />
            </Select.Trigger>
            <Select.Content align="end" className="settingsSelectMenu">
              <Select.Item value="all">全部</Select.Item>
              <Select.Item value="visible">已启用</Select.Item>
              <Select.Item value="hidden">已停用</Select.Item>
            </Select.Content>
          </Select.Root>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button size="sm" variant="ghost" disabled={!totalModelsCount || disconnected}>
                批量管理 <Icon name="chevron-down" size="xs" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" className="settingsSelectMenu">
              {[true, false].map((visible) => (
                <DropdownMenu.Item
                  key={String(visible)}
                  asChild
                  disabled={visible ? !totalHiddenCount : allHidden}
                  onSelect={() => void setAllModelsVisible(visible)}
                >
                  <button type="button" data-settings-action={toolGesture}>
                    {visible ? "启用全部模型" : "停用全部模型"}（{totalModelsCount}）
                  </button>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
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

        {totalModelsCount > 0 && !visibleModels.length && !hiddenModels.length && (
          <div className="harnessEmptyModels">
            没有符合条件的模型
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setModelFilter("");
                setModelScope("all");
              }}
            >
              清除筛选
            </Button>
          </div>
        )}

        {[...visibleModels, ...hiddenModels].map((m, index) => {
          const hidden = hiddenSet.has(m.id);
          const isDefault = !hidden && effectiveDefaultModel === m.id;
          const isCustom = Boolean(m.custom || customModelIds.has(m.id));
          return (
            <Fragment key={m.id}>
              {hidden && index === visibleModels.length && modelScope === "all" && (
                <div className="harnessHiddenGroupLabel" data-harness-hidden-group="true">
                  已停用
                </div>
              )}
              <div
                className={`row harnessModelRow${hidden ? " isHidden" : ""}`}
                data-harness-model-id={m.id}
                data-harness-model-hidden={hidden || undefined}
              >
                <div className="harnessModelMeta">
                  <span
                    className="harnessModelName"
                    title={m.name === m.id ? m.name : `${m.name} · ${m.id}`}
                  >
                    {m.name}
                  </span>
                  {isDefault && <span className="harnessModelTag isDefault">默认</span>}
                  {isCustom && <span className="harnessModelTag">自定义</span>}
                </div>
                <div className="harnessModelActions">
                  {!isDefault && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="harnessDefaultBtn"
                      aria-label={`将 ${m.name} 设为默认模型${hidden ? "并显示" : ""}`}
                      data-settings-action={toolGesture}
                      disabled={disconnected}
                      onClick={() => void selectDefaultModel(m.id)}
                    >
                      设为默认
                    </Button>
                  )}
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
                      <Icon name="trash" />
                    </Button>
                  )}
                  <Switch
                    aria-label={`在选择器中显示 ${m.name}`}
                    data-settings-action={toolGesture}
                    checked={!hidden}
                    disabled={disconnected}
                    onCheckedChange={(checked) => void toggleModelVisible(m.id, checked)}
                  />
                </div>
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
