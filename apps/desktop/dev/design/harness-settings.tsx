import { Button, Icon, Input, Switch } from "@koto/design";
import type { HarnessConfigPatch, HarnessConfigRecord, HarnessId } from "@koto/protocol";
import { useEffect, useMemo, useState } from "react";
import type { LocalView } from "../../src/onboarding-types.ts";
import { settingsGesture } from "../../src/settings-access.ts";
import { HARNESS_ORDER, HarnessMark, toolForHarnessId } from "./harness-meta.tsx";

export type HarnessCatalogViewItem = LocalView["harnesses"][number];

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

function statusDotKind(h: HarnessCatalogViewItem): "ready" | "attention" | "muted" {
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

export interface HarnessSettingsPanelProps {
  readonly harnesses: readonly HarnessCatalogViewItem[];
  readonly configs?: readonly HarnessConfigRecord[] | undefined;
  readonly targetKey?: string | undefined;
  readonly connected: boolean;
  readonly busy: boolean;
  readonly defaultHarnessId?: string | undefined;
  readonly onSelectDefaultHarness: (harnessId: string) => void;
  readonly onLoadConfigs?: () => Promise<void>;
  readonly onSaveTool: (patch: HarnessConfigPatch, reProbe?: boolean) => Promise<boolean>;
  readonly onProbe: () => Promise<void>;
}

export function HarnessSettingsPanel({
  harnesses,
  configs,
  targetKey,
  connected,
  busy,
  defaultHarnessId,
  onSelectDefaultHarness,
  onLoadConfigs,
  onSaveTool,
  onProbe,
}: HarnessSettingsPanelProps) {
  const ordered = useMemo(
    () =>
      [...harnesses].sort((a, b) => {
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
        busy={busy}
        isDefaultHarness={defaultHarnessId === active.id}
        onSelectDefaultHarness={onSelectDefaultHarness}
        onSaveTool={onSaveTool}
        onProbe={onProbe}
      />
    </div>
  );
}

interface HarnessDetailSectionProps {
  readonly harness: HarnessCatalogViewItem;
  readonly config?: HarnessConfigRecord | undefined;
  readonly targetKey?: string | undefined;
  readonly connected: boolean;
  readonly busy: boolean;
  readonly isDefaultHarness: boolean;
  readonly onSelectDefaultHarness: (harnessId: string) => void;
  readonly onSaveTool: (patch: HarnessConfigPatch, reProbe?: boolean) => Promise<boolean>;
  readonly onProbe: () => Promise<void>;
}

function HarnessDetailSection({
  harness,
  config,
  targetKey,
  connected,
  busy,
  isDefaultHarness,
  onSelectDefaultHarness,
  onSaveTool,
  onProbe,
}: HarnessDetailSectionProps) {
  const harnessId = harness.id as HarnessId;
  const runtimeMeta = HARNESS_RUNTIME_META[harnessId] ?? HARNESS_RUNTIME_META.acp;
  const defaultDisplayName = harness.defaultDisplayName ?? harness.name;
  const versionBadge = formatVersionBadge(harness.version);
  const accountSummary = formatAccountSummary(harness);

  const persistedDisplayName = config?.displayName ?? harness.customDisplayName ?? "";
  const persistedCliPath = config?.cliPath ?? "";
  const persistedCliArgs = formatCliArgsInput(config?.cliArgs);
  const persistedHomeDir = config?.homeDir ?? "";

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

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; invalid?: boolean } | null>(null);

  useEffect(() => {
    setDisplayName(persistedDisplayName);
  }, [persistedDisplayName]);
  useEffect(() => {
    setCliPath(persistedCliPath);
  }, [persistedCliPath]);
  useEffect(() => {
    setCliArgs(persistedCliArgs);
  }, [persistedCliArgs]);
  useEffect(() => {
    setHomeDir(persistedHomeDir);
  }, [persistedHomeDir]);
  useEffect(() => {
    setEnvRows(envRowsFromRecord(config?.env));
  }, [config?.env]);

  const hiddenSet = useMemo(
    () => new Set(config?.hiddenModels ?? harness.hiddenModels ?? []),
    [config?.hiddenModels, harness.hiddenModels],
  );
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

  const displayNameDirty = displayName.trim() !== persistedDisplayName;
  const runtimeDirty =
    cliPath.trim() !== persistedCliPath ||
    cliArgs.trim() !== persistedCliArgs ||
    (runtimeMeta.home !== undefined && homeDir.trim() !== persistedHomeDir);
  const envDirty = envSignature(envRows) !== recordEnvSignature(config?.env);

  const invalidEnvKey = envRows.find((row) => {
    const trimmed = row.key.trim();
    return trimmed.length > 0 && !ENV_KEY_PATTERN.test(trimmed);
  });

  const controlsDisabled = busy || saving || !connected;
  const gestureFor = (patch: HarnessConfigPatch) =>
    targetKey ? settingsGesture({ kind: "tool", targetKey, patch }) : undefined;
  const probeGesture = targetKey ? settingsGesture({ kind: "probe", targetKey }) : undefined;

  async function commitPatch(
    patch: HarnessConfigPatch,
    options?: { reProbe?: boolean; message?: string },
  ) {
    setSaving(true);
    setFeedback(null);
    try {
      const ok = await onSaveTool(patch, options?.reProbe);
      setFeedback(
        ok
          ? { text: options?.message ?? "已保存" }
          : { text: "保存失败，请检查本机服务连接后重试。", invalid: true },
      );
    } finally {
      setSaving(false);
    }
  }

  async function saveDisplayName() {
    if (!displayNameDirty || controlsDisabled) return;
    await commitPatch(
      { harnessId, displayName: displayName.trim() },
      { message: displayName.trim() ? "显示名称已更新" : "已恢复默认名称" },
    );
  }

  async function saveRuntime() {
    if (!runtimeDirty || controlsDisabled) return;
    const patch: HarnessConfigPatch = {
      harnessId,
      cliPath: cliPath.trim(),
      cliArgs: parseCliArgsInput(cliArgs),
      ...(runtimeMeta.home !== undefined ? { homeDir: homeDir.trim() } : {}),
    };
    await commitPatch(patch, { reProbe: true, message: "运行环境已保存并重新检查" });
  }

  async function saveEnvVars() {
    if (controlsDisabled || invalidEnvKey) return;
    const envObj: Record<string, string> = {};
    for (const row of envRows) {
      const key = row.key.trim();
      if (!key) continue;
      envObj[key] = row.value;
    }
    await commitPatch(
      { harnessId, env: envObj },
      { reProbe: true, message: "环境变量已保存并重新检查" },
    );
  }

  async function toggleModelVisible(modelId: string, show: boolean) {
    if (controlsDisabled) return;
    const next = new Set(hiddenSet);
    if (show) {
      next.delete(modelId);
    } else {
      next.add(modelId);
    }
    await commitPatch(
      { harnessId, hiddenModels: Array.from(next) },
      { message: show ? "已在模型选择器中显示" : "已在模型选择器中隐藏" },
    );
  }

  async function toggleAllModels() {
    if (controlsDisabled || totalModelsCount === 0) return;
    const nextHidden = allHidden ? [] : harness.models.map((m) => m.id);
    await commitPatch(
      { harnessId, hiddenModels: nextHidden },
      { message: allHidden ? "已全部启用模型显示" : "已隐藏全部模型" },
    );
  }

  async function selectDefaultModel(modelId: string) {
    if (controlsDisabled) return;
    const nextHidden = new Set(hiddenSet);
    nextHidden.delete(modelId);
    const patch: HarnessConfigPatch = {
      harnessId,
      defaultModel: modelId,
      ...(nextHidden.size !== hiddenSet.size ? { hiddenModels: Array.from(nextHidden) } : {}),
    };
    await commitPatch(patch, { message: `已将 ${modelId} 设为默认模型` });
  }

  async function addCustomModel() {
    const id = newModelId.trim();
    const name = newModelName.trim();
    if (!id || controlsDisabled) return;
    if (harness.models.some((m) => m.id === id)) {
      setFeedback({ text: `模型 ${id} 已在列表中`, invalid: true });
      return;
    }
    const nextCustom = [...customModelsList, { id, ...(name ? { name } : {}) }];
    const ok = await onSaveTool({ harnessId, customModels: nextCustom });
    if (ok) {
      setNewModelId("");
      setNewModelName("");
      setAddingModel(false);
      setFeedback({ text: `已添加自定义模型 ${name || id}` });
    } else {
      setFeedback({ text: "添加自定义模型失败，请重试。", invalid: true });
    }
  }

  async function removeCustomModel(modelId: string) {
    if (controlsDisabled) return;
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

  const effectiveDefaultModel = harness.defaultModel;
  const statusLabel = harness.unavailable ?? "已就绪";
  const statusTone = statusDotKind(harness);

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
          {!harness.unavailable && (
            <Button
              type="button"
              size="sm"
              variant={isDefaultHarness ? "secondary" : "ghost"}
              disabled={isDefaultHarness}
              onClick={() => onSelectDefaultHarness(harness.id)}
            >
              {isDefaultHarness ? "默认新建工具" : "设为默认工具"}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-settings-action={probeGesture}
            disabled={controlsDisabled}
            onClick={() => void onProbe()}
          >
            <Icon name="rotate-cw" size="xs" />
            重新检查
          </Button>
          <Switch
            aria-label={`启用 ${harness.name}`}
            checked={harness.enabled !== false}
            disabled={controlsDisabled}
            onCheckedChange={(checked) =>
              void commitPatch(
                { harnessId, enabled: checked },
                { message: checked ? "已启用" : "已停用" },
              )
            }
          />
        </div>
      </div>

      {feedback && (
        <p
          role="status"
          className="harnessFeedbackBanner"
          data-invalid={feedback.invalid ? "true" : undefined}
        >
          {feedback.text}
        </p>
      )}

      <h4>状态</h4>
      <div className="formGroup">
        <div className="row harnessStatusRow">
          <div className="harnessRowText">
            <div className="harnessStatusHeadline">
              <span className={`harnessStatusBadge is-${statusTone}`}>{statusLabel}</span>
              {accountSummary && (
                <span className="harnessAccountSummary" data-harness-account="true">
                  {accountSummary}
                </span>
              )}
            </div>
            {harness.unavailable && harness.installHint && (
              <small>
                请在终端执行 <code>{harness.installHint}</code> 后点击「重新检查」
              </small>
            )}
            {harness.unavailable && !harness.installHint && harness.statusMessage && (
              <small>{harness.statusMessage}</small>
            )}
            {!harness.unavailable && !accountSummary && <small>已就绪，可用于新建或恢复会话</small>}
          </div>
          {!harness.unavailable && (
            <span className="harnessMetaStat">{totalModelsCount} 个模型</span>
          )}
        </div>

        <div className="row harnessFieldRow">
          <div className="harnessRowText">
            <label htmlFor={`harness-name-${harness.id}`}>显示名称</label>
            <small>在设置与模型选择器中展示的名称，留空则恢复默认</small>
          </div>
          <div className="harnessFieldControl">
            <Input
              id={`harness-name-${harness.id}`}
              placeholder={defaultDisplayName}
              value={displayName}
              disabled={controlsDisabled}
              onChange={(e) => setDisplayName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void saveDisplayName();
                }
              }}
            />
            {displayNameDirty && (
              <Button
                type="button"
                size="sm"
                data-settings-action={gestureFor({ harnessId, displayName: displayName.trim() })}
                disabled={controlsDisabled}
                onClick={() => void saveDisplayName()}
              >
                保存
              </Button>
            )}
          </div>
        </div>
      </div>

      <h4>运行环境</h4>
      <div className="formGroup">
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
              placeholder={runtimeMeta.cliPlaceholder}
              value={cliPath}
              disabled={controlsDisabled}
              onChange={(e) => setCliPath(e.target.value)}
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
                placeholder={runtimeMeta.home.placeholder}
                value={homeDir}
                disabled={controlsDisabled}
                onChange={(e) => setHomeDir(e.target.value)}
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
              placeholder={runtimeMeta.argsPlaceholder}
              value={cliArgs}
              disabled={controlsDisabled}
              onChange={(e) => setCliArgs(e.target.value)}
            />
          </div>
        </div>

        {runtimeDirty && (
          <div className="row harnessCardActionsRow">
            <small>修改运行环境后将自动重新检查状态与可用模型</small>
            <div className="harnessActionButtons">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={controlsDisabled}
                onClick={() => {
                  setCliPath(persistedCliPath);
                  setCliArgs(persistedCliArgs);
                  setHomeDir(persistedHomeDir);
                }}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-settings-action={gestureFor({
                  harnessId,
                  cliPath: cliPath.trim(),
                  cliArgs: parseCliArgsInput(cliArgs),
                })}
                disabled={controlsDisabled}
                onClick={() => void saveRuntime()}
              >
                保存并检查
              </Button>
            </div>
          </div>
        )}
      </div>

      <h4>环境变量</h4>
      <div className="formGroup">
        <div className="row harnessEnvHeaderRow">
          <div className="harnessRowText">
            <span>自定义变量</span>
            <small>启动此智能体时注入的 API Key、基础 URL 与其他 CLI 环境变量</small>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={controlsDisabled}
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

        {envRows.map((row) => (
          <div key={row.rowId} className="row harnessEnvRow" data-harness-env-row="true">
            <Input
              aria-label="变量名"
              className="harnessEnvKeyInput"
              placeholder="变量名（如 OPENAI_BASE_URL）"
              value={row.key}
              disabled={controlsDisabled}
              onChange={(e) =>
                setEnvRows((prev) =>
                  prev.map((item) =>
                    item.rowId === row.rowId ? { ...item, key: e.target.value } : item,
                  ),
                )
              }
            />
            <span className="harnessEnvEquals" aria-hidden="true">
              =
            </span>
            <Input
              aria-label="变量值"
              className="harnessEnvValInput"
              placeholder="变量值"
              value={row.value}
              disabled={controlsDisabled}
              onChange={(e) =>
                setEnvRows((prev) =>
                  prev.map((item) =>
                    item.rowId === row.rowId ? { ...item, value: e.target.value } : item,
                  ),
                )
              }
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`删除变量 ${row.key || "未命名"}`}
              disabled={controlsDisabled}
              onClick={() => setEnvRows((prev) => prev.filter((item) => item.rowId !== row.rowId))}
            >
              <Icon name="trash" size="xs" />
            </Button>
          </div>
        ))}

        {invalidEnvKey && (
          <p role="status" data-invalid="true">
            变量名「{invalidEnvKey.key}」格式不正确，仅支持字母、数字和下划线且不能以数字开头
          </p>
        )}

        {envDirty && (
          <div className="row harnessCardActionsRow">
            <small>环境变量仅保存在本机配置文件中，不会同步至其他设备</small>
            <div className="harnessActionButtons">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={controlsDisabled}
                onClick={() => setEnvRows(envRowsFromRecord(config?.env))}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-settings-action={gestureFor({ harnessId, env: {} })}
                disabled={controlsDisabled || Boolean(invalidEnvKey)}
                onClick={() => void saveEnvVars()}
              >
                保存变量
              </Button>
            </div>
          </div>
        )}
      </div>

      <h4>模型</h4>
      <div className="formGroup">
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
                  size="sm"
                  variant="ghost"
                  data-settings-action={gestureFor({ harnessId, hiddenModels: [] })}
                  disabled={controlsDisabled}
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
              size="sm"
              variant="ghost"
              disabled={controlsDisabled}
              onClick={() => setAddingModel((prev) => !prev)}
            >
              <Icon name="plus" size="xs" />
              添加自定义模型
            </Button>
          </div>
        </div>

        {addingModel && (
          <div className="row harnessAddModelRow" data-harness-add-model="true">
            <Input
              aria-label="自定义模型 ID"
              placeholder="模型 ID（必填）"
              value={newModelId}
              disabled={controlsDisabled}
              onChange={(e) => setNewModelId(e.target.value)}
            />
            <Input
              aria-label="自定义模型显示名称"
              placeholder="显示名称（可选）"
              value={newModelName}
              disabled={controlsDisabled}
              onChange={(e) => setNewModelName(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              data-settings-action={gestureFor({ harnessId, customModels: [] })}
              disabled={controlsDisabled || !newModelId.trim()}
              onClick={() => void addCustomModel()}
            >
              添加
            </Button>
            <Button
              type="button"
              size="sm"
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
                data-settings-action={gestureFor({ harnessId, defaultModel: m.id })}
                disabled={controlsDisabled || isDefault}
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
                    variant="ghost"
                    aria-label={`移除自定义模型 ${m.name}`}
                    disabled={controlsDisabled}
                    onClick={() => void removeCustomModel(m.id)}
                  >
                    <Icon name="trash" size="xs" />
                  </Button>
                )}
                <Switch
                  aria-label={`在选择器中显示 ${m.name}`}
                  checked={true}
                  disabled={controlsDisabled}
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
                    data-settings-action={gestureFor({ harnessId, defaultModel: m.id })}
                    disabled={controlsDisabled}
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
                        variant="ghost"
                        aria-label={`移除自定义模型 ${m.name}`}
                        disabled={controlsDisabled}
                        onClick={() => void removeCustomModel(m.id)}
                      >
                        <Icon name="trash" size="xs" />
                      </Button>
                    )}
                    <Switch
                      aria-label={`在选择器中显示 ${m.name}`}
                      checked={false}
                      disabled={controlsDisabled}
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
