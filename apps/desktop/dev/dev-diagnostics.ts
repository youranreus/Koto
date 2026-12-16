import { appendFileSync, mkdirSync } from "node:fs";
import http from "node:http";
import { dirname } from "node:path";
import { PROTOCOL_VERSION } from "@koto/protocol";
import type { HubStatus, View } from "../src/access.ts";
import type { DevRuntimeMode } from "./electron-status.ts";

export type DevLogLevel = "info" | "warn" | "error";
export type DevLogSource = "runner" | "main" | "machine" | "ipc";

export interface DevLogEntry {
  readonly timestamp: string;
  readonly level: DevLogLevel;
  readonly source: DevLogSource;
  readonly message: string;
}

export interface DevDiagnosticsVersions {
  readonly app: string;
  readonly electron: string | null;
  readonly node: string;
  readonly protocol: string;
  readonly machine: string | null;
}

export interface DevDiagnosticsWindow {
  readonly connected: boolean;
  readonly count: number;
  readonly windows: number;
  readonly url: string | null;
  readonly sandbox: boolean | null;
  readonly contextIsolation: boolean | null;
}

export interface DevDiagnosticsIpc {
  readonly channels: readonly string[];
  readonly totalCalls: number;
  readonly errorCount: number;
  readonly lastError: string | null;
  readonly originChecked: boolean;
}

export interface DevDiagnosticsMachine {
  readonly instance: string | null;
  readonly harnessMode: "mock" | "test" | "real";
  readonly discoveryHome: string | null;
  readonly desktopDataDir: string | null;
  readonly workspaceDir: string | null;
  readonly logsDir: string | null;
  readonly connected: boolean;
  readonly fallbackBlocked: boolean;
  readonly machineId: string | null;
  readonly epochId: string | null;
  readonly pid: number | null;
  readonly managedBy: string | null;
  readonly lastError: string | null;
}

export interface DevDiagnosticsHub {
  readonly status: HubStatus;
  readonly required: false;
  readonly note: string;
}

export interface DevDiagnosticsInstanceSummary {
  readonly id: string;
  readonly mode: Exclude<DevRuntimeMode, "web:mock">;
  readonly instance: string | null;
  readonly connected: boolean;
  readonly pid: number | null;
}

export interface DevDiagnosticsSessionSync {
  readonly projectCount: number;
  readonly sessionCount: number;
  readonly activeProjectId: string | null;
  readonly activeSessionId: string | null;
  readonly detail: string | null;
  readonly revision: number;
  readonly pendingRequests: number;
  readonly turnActive: boolean;
}

export interface DevDiagnosticsHarness {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly modelCount: number;
  readonly models: readonly string[];
}

export interface DevDiagnosticsSnapshot {
  readonly mode: DevRuntimeMode;
  readonly updatedAt: string;
  readonly instances: readonly DevDiagnosticsInstanceSummary[];
  readonly versions: DevDiagnosticsVersions;
  readonly window: DevDiagnosticsWindow;
  readonly ipc: DevDiagnosticsIpc;
  readonly machine: DevDiagnosticsMachine;
  readonly hub: DevDiagnosticsHub;
  readonly sessionSync: DevDiagnosticsSessionSync;
  readonly harnesses: readonly DevDiagnosticsHarness[];
  readonly logs: readonly DevLogEntry[];
}

export interface ElectronDiagnosticsReport {
  readonly mode: Exclude<DevRuntimeMode, "web:mock">;
  readonly appVersion?: string | undefined;
  readonly electronVersion?: string | null | undefined;
  readonly machineVersion?: string | null | undefined;
  readonly window: DevDiagnosticsWindow;
  readonly ipc: DevDiagnosticsIpc;
  readonly machine: DevDiagnosticsMachine;
  readonly hub: DevDiagnosticsHub;
  readonly sessionSync: DevDiagnosticsSessionSync;
  readonly harnesses: readonly DevDiagnosticsHarness[];
  readonly logs?: readonly DevLogEntry[] | undefined;
}

const REDACTED = "[已脱敏]";
const MAX_LOGS = 60;

const SENSITIVE_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly replace: string }> = [
  // Authorization headers & Bearer tokens
  {
    pattern: /(Authorization\s*:\s*Bearer\s+)[^\s"',;]+/gi,
    replace: `$1${REDACTED}`,
  },
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: `$1${REDACTED}`,
  },
  // Cookie / Set-Cookie headers
  {
    pattern: /((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi,
    replace: `$1${REDACTED}`,
  },
  // JSON secret fields: "token", "loopbackToken", "apiKey", "secret", "sealed", etc.
  {
    pattern:
      /("(?:token|loopbackToken|authToken|hubToken|machineToken|clientToken|accessToken|refreshToken|apiKey|api_key|secret|deviceSecret|password|sealed|authorization|cookie|code)"\s*:\s*")[^"]*(")/gi,
    replace: `$1${REDACTED}$2`,
  },
  // Query/kv secret fields: token=..., loopback_token=..., code=..., api_key=..., password=..., secret=...
  {
    pattern:
      /\b(token|loopback_?token|auth_?token|hub_?token|machine_?token|client_?token|access_?token|refresh_?token|api_?key|secret|device_?secret|password|code)=([^\s&"',;]+)/gi,
    replace: `$1=${REDACTED}`,
  },
  // Common provider API keys & JWTs
  {
    pattern: /\bsk-[A-Za-z0-9_-]{12,}\b/g,
    replace: REDACTED,
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
    replace: REDACTED,
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replace: REDACTED,
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: REDACTED,
  },
];

export function redactSensitiveText(input: string): string {
  let result = input;
  for (const rule of SENSITIVE_PATTERNS) {
    result = result.replace(rule.pattern, rule.replace);
  }
  return result;
}

export function sanitizeLogEntry(entry: DevLogEntry): DevLogEntry {
  return {
    timestamp: entry.timestamp,
    level: entry.level,
    source: entry.source,
    message: redactSensitiveText(entry.message),
  };
}

function sanitizeNullableString(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return redactSensitiveText(value);
}

function parseHubStatus(value: unknown): HubStatus {
  if (
    value === "unpaired" ||
    value === "reconnect" ||
    value === "offline" ||
    value === "connected" ||
    value === "waiting"
  ) {
    return value;
  }
  return "unpaired";
}

export function postDevJson(serverUrl: string, path: string, body: unknown): void {
  const payload = JSON.stringify(body);
  const target = new URL(path, serverUrl);
  const req = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      },
    },
    (res) => {
      res.resume();
    },
  );
  req.on("error", () => {});
  req.end(payload);
}

export function extractViewDiagnostics(view: View | undefined): {
  sessionSync: DevDiagnosticsSessionSync;
  harnesses: readonly DevDiagnosticsHarness[];
  hubStatus: HubStatus;
} {
  return {
    hubStatus: view?.hubStatus ?? "unpaired",
    sessionSync: {
      projectCount: view?.projects.length ?? 0,
      sessionCount: view?.directory?.items.length ?? 0,
      activeProjectId: view?.projectId ?? null,
      activeSessionId: view?.sessionId ?? null,
      detail: view?.detail ?? null,
      revision: view?.revision ?? 0,
      pendingRequests: view?.requests?.length ?? 0,
      turnActive: Boolean(view?.turnActive),
    },
    harnesses: (view?.harnesses ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      available: !item.unavailable,
      unavailableReason: item.unavailable ?? null,
      modelCount: item.models.length,
      models: item.models.map((m) => m.id),
    })),
  };
}

export class RedactedDevLogger {
  private readonly entries: DevLogEntry[] = [];
  private readonly filePath: string | undefined;
  private readonly maxEntries: number;

  constructor(filePath?: string, maxEntries = MAX_LOGS) {
    this.filePath = filePath;
    this.maxEntries = maxEntries;
  }

  log(level: DevLogLevel, source: DevLogSource, message: string): DevLogEntry {
    const entry = sanitizeLogEntry({
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
    });
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    if (this.filePath) {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
        appendFileSync(
          this.filePath,
          `${entry.timestamp} [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}\n`,
          { mode: 0o600 },
        );
      } catch {
        // Logging must never crash the dev process.
      }
    }
    return entry;
  }

  list(): readonly DevLogEntry[] {
    return [...this.entries];
  }
}

export class DevDiagnosticsStore {
  private readonly reports = new Map<string, ElectronDiagnosticsReport>();
  private readonly serverLogs: DevLogEntry[] = [];
  private readonly listeners = new Set<(snapshot: DevDiagnosticsSnapshot) => void>();
  private readonly appVersion: string;
  private updatedAt = new Date().toISOString();

  constructor(appVersion = "0.0.0") {
    this.appVersion = appVersion;
  }

  recordServerLog(level: DevLogLevel, source: DevLogSource, message: string): void {
    this.serverLogs.push(
      sanitizeLogEntry({
        timestamp: new Date().toISOString(),
        level,
        source,
        message,
      }),
    );
    if (this.serverLogs.length > MAX_LOGS) {
      this.serverLogs.splice(0, this.serverLogs.length - MAX_LOGS);
    }
    this.updatedAt = new Date().toISOString();
    this.broadcast();
  }

  updateElectron(id: string, report: ElectronDiagnosticsReport): DevDiagnosticsSnapshot {
    const sanitized: ElectronDiagnosticsReport = {
      mode: report.mode,
      appVersion: report.appVersion,
      electronVersion: report.electronVersion ?? null,
      machineVersion: report.machineVersion ?? null,
      window: {
        connected: Boolean(report.window.connected),
        count: Math.max(0, Math.floor(report.window.count)),
        windows: Math.max(0, Math.floor(report.window.windows)),
        url: sanitizeNullableString(report.window.url),
        sandbox: report.window.sandbox ?? null,
        contextIsolation: report.window.contextIsolation ?? null,
      },
      ipc: {
        channels: [...report.ipc.channels],
        totalCalls: Math.max(0, Math.floor(report.ipc.totalCalls)),
        errorCount: Math.max(0, Math.floor(report.ipc.errorCount)),
        lastError: sanitizeNullableString(report.ipc.lastError),
        originChecked: Boolean(report.ipc.originChecked),
      },
      machine: {
        instance: sanitizeNullableString(report.machine.instance),
        harnessMode: report.machine.harnessMode,
        discoveryHome: sanitizeNullableString(report.machine.discoveryHome),
        desktopDataDir: sanitizeNullableString(report.machine.desktopDataDir),
        workspaceDir: sanitizeNullableString(report.machine.workspaceDir),
        logsDir: sanitizeNullableString(report.machine.logsDir),
        connected: Boolean(report.machine.connected),
        fallbackBlocked: Boolean(report.machine.fallbackBlocked),
        machineId: sanitizeNullableString(report.machine.machineId),
        epochId: sanitizeNullableString(report.machine.epochId),
        pid: typeof report.machine.pid === "number" ? report.machine.pid : null,
        managedBy: sanitizeNullableString(report.machine.managedBy),
        lastError: sanitizeNullableString(report.machine.lastError),
      },
      hub: {
        status: parseHubStatus(report.hub.status),
        required: false,
        note: sanitizeNullableString(report.hub.note) ?? "当前联调无须启动真实 Hub",
      },
      sessionSync: {
        projectCount: Math.max(0, Math.floor(report.sessionSync.projectCount)),
        sessionCount: Math.max(0, Math.floor(report.sessionSync.sessionCount)),
        activeProjectId: sanitizeNullableString(report.sessionSync.activeProjectId),
        activeSessionId: sanitizeNullableString(report.sessionSync.activeSessionId),
        detail: sanitizeNullableString(report.sessionSync.detail),
        revision: Math.max(0, Math.floor(report.sessionSync.revision)),
        pendingRequests: Math.max(0, Math.floor(report.sessionSync.pendingRequests)),
        turnActive: Boolean(report.sessionSync.turnActive),
      },
      harnesses: report.harnesses.map((item) => ({
        id: item.id,
        name: item.name,
        available: Boolean(item.available),
        unavailableReason: sanitizeNullableString(item.unavailableReason),
        modelCount: Math.max(0, Math.floor(item.modelCount)),
        models: item.models.map((m) => redactSensitiveText(m)),
      })),
      logs: (report.logs ?? []).slice(-MAX_LOGS).map(sanitizeLogEntry),
    };

    // Re-insert so Map iteration order tracks the most recently updated instance last.
    this.reports.delete(id);
    this.reports.set(id, sanitized);
    this.updatedAt = new Date().toISOString();
    return this.broadcast();
  }

  removeElectron(id: string): DevDiagnosticsSnapshot {
    if (!this.reports.delete(id)) return this.snapshot();
    this.updatedAt = new Date().toISOString();
    return this.broadcast();
  }

  snapshot(): DevDiagnosticsSnapshot {
    // Prefer the most recently updated desktop:dev report when present, otherwise the most recent mock report.
    const entries = [...this.reports.entries()];
    const instances: DevDiagnosticsInstanceSummary[] = entries.map(([id, entry]) => ({
      id,
      mode: entry.mode,
      instance: entry.machine.instance,
      connected: entry.machine.connected,
      pid: entry.machine.pid,
    }));
    const devEntries = entries.filter(([, entry]) => entry.mode === "desktop:dev");
    const active =
      devEntries[devEntries.length - 1]?.[1] ?? entries[entries.length - 1]?.[1] ?? undefined;

    if (!active) {
      return {
        mode: "web:mock",
        updatedAt: this.updatedAt,
        instances: [],
        versions: {
          app: this.appVersion,
          electron: null,
          node: process.version,
          protocol: String(PROTOCOL_VERSION),
          machine: null,
        },
        window: {
          connected: false,
          count: 0,
          windows: 0,
          url: null,
          sandbox: null,
          contextIsolation: null,
        },
        ipc: {
          channels: [],
          totalCalls: 0,
          errorCount: 0,
          lastError: null,
          originChecked: true,
        },
        machine: {
          instance: null,
          harnessMode: "mock",
          discoveryHome: null,
          desktopDataDir: null,
          workspaceDir: null,
          logsDir: null,
          connected: false,
          fallbackBlocked: true,
          machineId: null,
          epochId: null,
          pid: null,
          managedBy: null,
          lastError: null,
        },
        hub: {
          status: "unpaired",
          required: false,
          note: "当前联调无须启动真实 Hub",
        },
        sessionSync: {
          projectCount: 0,
          sessionCount: 0,
          activeProjectId: null,
          activeSessionId: null,
          detail: null,
          revision: 0,
          pendingRequests: 0,
          turnActive: false,
        },
        harnesses: [],
        logs: [...this.serverLogs],
      };
    }

    const mergedLogs = [...this.serverLogs, ...(active.logs ?? [])]
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(-MAX_LOGS);

    return {
      mode: active.mode,
      updatedAt: this.updatedAt,
      instances,
      versions: {
        app: active.appVersion ?? this.appVersion,
        electron: active.electronVersion ?? null,
        node: process.version,
        protocol: String(PROTOCOL_VERSION),
        machine: active.machineVersion ?? null,
      },
      window: {
        ...active.window,
        count: entries.length,
        windows: entries.reduce((sum, [, item]) => sum + item.window.windows, 0),
      },
      ipc: active.ipc,
      machine: active.machine,
      hub: active.hub,
      sessionSync: active.sessionSync,
      harnesses: active.harnesses,
      logs: mergedLogs,
    };
  }

  subscribe(listener: (snapshot: DevDiagnosticsSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private broadcast(): DevDiagnosticsSnapshot {
    const snap = this.snapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
    return snap;
  }
}
