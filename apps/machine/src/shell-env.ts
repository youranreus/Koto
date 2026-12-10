import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { type DiskSpaceCheckOptions, writeFileAtomic } from "./fs-atomic.ts";

export const CAPTURED_ENV_KEYS = [
  "PATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "SSH_AUTH_SOCK",
  "__MISE_DIFF",
] as const;

export const STRIPPED_STALE_ENV_KEYS = new Set<string>(["FNM_MULTISHELL_PATH"]);

const START_MARKER = "__KOTO_ENV_START__";
const END_MARKER = "__KOTO_ENV_END__";
const DEFAULT_SHELL_CAPTURE_TIMEOUT_MS = 10_000;

export interface ShellEnvCachePayload {
  readonly capturedAt: string;
  readonly shell: string;
  readonly env: Record<string, string>;
}

export type LoginShellCapturer = (
  shell: string,
  signal?: AbortSignal,
) => Promise<Record<string, string>>;

export function parseServiceEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {};
  }
  const content = readFileSync(filePath, "utf8");
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

export function filterCapturedEnv(rawEnv: Record<string, string>): Record<string, string> {
  const captured: Record<string, string> = {};
  for (const key of CAPTURED_ENV_KEYS) {
    if (STRIPPED_STALE_ENV_KEYS.has(key)) {
      continue;
    }
    const value = rawEnv[key];
    if (typeof value === "string" && value.length > 0) {
      captured[key] = value;
    }
  }
  return captured;
}

export function parseMarkerDelimitedEnv(output: string): Record<string, string> {
  const lines = output.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => line.trim() === START_MARKER);
  if (startIdx === -1) {
    return {};
  }
  const endIdx = lines.findIndex((line, idx) => idx > startIdx && line.trim() === END_MARKER);
  if (endIdx === -1) {
    return {};
  }

  const block = lines.slice(startIdx + 1, endIdx).join("\n");
  const entries = block.includes("\0") ? block.split("\0") : lines.slice(startIdx + 1, endIdx);

  const env: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.length === 0) {
      continue;
    }
    const eqIndex = entry.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = entry.slice(0, eqIndex);
    const value = entry.slice(eqIndex + 1);
    if (!STRIPPED_STALE_ENV_KEYS.has(key)) {
      env[key] = value;
    }
  }
  return filterCapturedEnv(env);
}

export function buildShellCaptureCommand(shellPath: string): {
  readonly args: string[];
} {
  const shellName = basename(shellPath).toLowerCase();
  if (shellName === "fish") {
    return {
      args: [
        "-l",
        "-i",
        "-c",
        `printf '\\n${START_MARKER}\\n'; env -0; printf '\\n${END_MARKER}\\n'`,
      ],
    };
  }
  if (shellName === "nu" || shellName === "nushell") {
    return {
      args: ["-l", "-c", `print "${START_MARKER}"; ^env -0; print "\n${END_MARKER}"`],
    };
  }
  // zsh / bash / sh: clear DEBUG traps that can pollute interactive stdout
  return {
    args: [
      "-ilc",
      `trap - DEBUG 2>/dev/null || true; printf '\\n${START_MARKER}\\n'; env -0; printf '\\n${END_MARKER}\\n'`,
    ],
  };
}

export function captureLoginShellEnv(
  shellPath: string = process.env.SHELL ?? "/bin/zsh",
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_SHELL_CAPTURE_TIMEOUT_MS,
): Promise<Record<string, string>> {
  return new Promise<Record<string, string>>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Shell environment capture aborted"));
      return;
    }

    const { args } = buildShellCaptureCommand(shellPath);
    const child = spawn(shellPath, args, {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        HOME: process.env.HOME ?? "",
        USER: process.env.USER ?? "",
        SHELL: shellPath,
        TERM: "dumb",
      },
    });

    const chunks: Buffer[] = [];
    let settled = false;

    const killTree = (): void => {
      try {
        if (child.pid !== undefined) {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      killTree();
      reject(new Error("Shell environment capture aborted"));
    };

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      killTree();
      reject(new Error(`Shell environment capture timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();

    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });

    child.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (code !== 0) {
        reject(new Error(`Login shell exited with code ${String(code)}`));
        return;
      }
      const stdout = Buffer.concat(chunks).toString("utf8");
      resolve(parseMarkerDelimitedEnv(stdout));
    });
  });
}

export function loadShellEnvCacheSync(cachePath: string): ShellEnvCachePayload | null {
  if (!existsSync(cachePath)) {
    return null;
  }
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf8")) as unknown;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return null;
    }
    const obj = raw as Record<string, unknown>;
    if (
      typeof obj.capturedAt !== "string" ||
      typeof obj.shell !== "string" ||
      obj.env === null ||
      typeof obj.env !== "object" ||
      Array.isArray(obj.env)
    ) {
      return null;
    }
    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.env as Record<string, unknown>)) {
      if (typeof v === "string" && !STRIPPED_STALE_ENV_KEYS.has(k)) {
        cleanEnv[k] = v;
      }
    }
    return {
      capturedAt: obj.capturedAt,
      shell: obj.shell,
      env: cleanEnv,
    };
  } catch {
    return null;
  }
}

export function saveShellEnvCache(
  cachePath: string,
  payload: ShellEnvCachePayload,
  diskSpaceCheck?: DiskSpaceCheckOptions,
): void {
  writeFileAtomic(cachePath, `${JSON.stringify(payload, null, 2)}\n`, {
    mode: 0o600,
    ...(diskSpaceCheck !== undefined ? { diskSpaceCheck } : {}),
  });
}

export interface ShellEnvManagerOptions {
  readonly cachePath: string;
  readonly serviceEnvPath: string;
  readonly shell?: string;
  readonly capturer?: LoginShellCapturer;
  readonly onRefreshed?: (env: Record<string, string>) => void;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions;
}

export class ShellEnvManager {
  private readonly cachePath: string;
  private readonly serviceEnvPath: string;
  private readonly shell: string;
  private readonly capturer: LoginShellCapturer;
  private readonly onRefreshed: ((env: Record<string, string>) => void) | undefined;
  private readonly diskSpaceCheck: DiskSpaceCheckOptions | undefined;

  private currentEnv: Record<string, string> = {};
  private loadedFromCache = false;
  private refreshAbort: AbortController | null = null;
  private refreshPromise: Promise<Record<string, string> | null> | null = null;

  constructor(options: ShellEnvManagerOptions) {
    this.cachePath = options.cachePath;
    this.serviceEnvPath = options.serviceEnvPath;
    this.shell = options.shell ?? process.env.SHELL ?? "/bin/zsh";
    this.capturer = options.capturer ?? ((shell, signal) => captureLoginShellEnv(shell, signal));
    this.onRefreshed = options.onRefreshed;
    this.diskSpaceCheck = options.diskSpaceCheck;
  }

  /**
   * Zero-blocking startup load: consumes cached shell-env-cache.json + service.env overrides immediately.
   */
  loadCachedSync(): Record<string, string> {
    const cached = loadShellEnvCacheSync(this.cachePath);
    const overrides = parseServiceEnvFile(this.serviceEnvPath);

    if (cached !== null) {
      this.loadedFromCache = true;
      this.currentEnv = {
        ...cached.env,
        ...overrides,
      };
    } else {
      this.loadedFromCache = false;
      this.currentEnv = {
        ...overrides,
      };
    }
    return { ...this.currentEnv };
  }

  get isLoadedFromCache(): boolean {
    return this.loadedFromCache;
  }

  getEnv(): Record<string, string> {
    return { ...this.currentEnv };
  }

  /**
   * Builds a merged child-process environment by layering cached/refreshed login shell env
   * and `service.env` overrides over `baseEnv` (default `process.env`), stripping stale keys.
   */
  buildChildEnv(
    extraEnv?: Readonly<Record<string, string | undefined>>,
    baseEnv: NodeJS.ProcessEnv = process.env,
  ): NodeJS.ProcessEnv {
    const merged: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(baseEnv)) {
      if (!STRIPPED_STALE_ENV_KEYS.has(key) && value !== undefined) {
        merged[key] = value;
      }
    }
    for (const [key, value] of Object.entries(this.currentEnv)) {
      if (!STRIPPED_STALE_ENV_KEYS.has(key)) {
        merged[key] = value;
      }
    }
    if (extraEnv !== undefined) {
      for (const [key, value] of Object.entries(extraEnv)) {
        if (value === undefined) {
          delete merged[key];
        } else {
          merged[key] = value;
        }
      }
    }
    return merged;
  }

  /**
   * Starts non-blocking background refresh via login shell, updating cache atomically on completion.
   */
  refreshInBackground(): Promise<Record<string, string> | null> {
    if (this.refreshPromise !== null) {
      return this.refreshPromise;
    }

    const abortController = new AbortController();
    this.refreshAbort = abortController;

    const promise = this.runRefresh(abortController);
    this.refreshPromise = promise;
    void promise.finally(() => {
      if (this.refreshAbort === abortController) {
        this.refreshAbort = null;
      }
      if (this.refreshPromise === promise) {
        this.refreshPromise = null;
      }
    });
    return promise;
  }

  private async runRefresh(
    abortController: AbortController,
  ): Promise<Record<string, string> | null> {
    try {
      const captured = filterCapturedEnv(await this.capturer(this.shell, abortController.signal));
      if (abortController.signal.aborted) {
        return null;
      }
      const overrides = parseServiceEnvFile(this.serviceEnvPath);
      const merged: Record<string, string> = {
        ...captured,
        ...overrides,
      };
      this.currentEnv = merged;
      saveShellEnvCache(
        this.cachePath,
        {
          capturedAt: new Date().toISOString(),
          shell: this.shell,
          env: captured,
        },
        this.diskSpaceCheck,
      );
      this.onRefreshed?.({ ...merged });
      return { ...merged };
    } catch {
      return null;
    }
  }

  stop(): void {
    if (this.refreshAbort !== null) {
      this.refreshAbort.abort();
      this.refreshAbort = null;
    }
  }
}
