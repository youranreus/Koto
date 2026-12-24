import type { SDKModel, SdkCredentialStore } from "@cursor/sdk";
import type {
  HarnessAuthCancelResult,
  HarnessAuthLogoutResult,
  HarnessAuthPollResult,
  HarnessAuthStartResult,
  HarnessCapabilities,
  InteractionMode,
  RuntimeMode,
} from "@koto/protocol";
import type { DiskSpaceCheckOptions } from "../fs-atomic.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessProbeOptions,
  HarnessProbeResult,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessRuntimeConfigOverride,
  HarnessSessionHandle,
} from "./adapter.ts";
import { CursorAuthManager, type CursorLoginFn } from "./cursor-auth.ts";
import {
  CursorCatalogClient,
  type CursorCatalogClientOptions,
  probeCursorCatalog,
} from "./cursor-catalog.ts";
import {
  CursorFileCredentialStore,
  hasCursorApiKeyOverride,
  resolveCursorCredential,
} from "./cursor-credentials.ts";

export const CURSOR_SUPPORTED_RUNTIME_MODES: readonly RuntimeMode[] = ["auto", "full-access"];

export function createDefaultCursorCapabilities(): HarnessCapabilities {
  return {
    resumeSession: true,
    loadSession: true,
    listSessions: false,
    cancelTurn: true,
    steerTurn: true,
    requestPermission: false,
    thinkingStream: true,
    planStream: true,
    diffStream: false,
    imageInput: true,
    embeddedContext: true,
    rewindCheckpoint: false,
    availableModes: [...CURSOR_SUPPORTED_RUNTIME_MODES],
    supportedRuntimeModes: [...CURSOR_SUPPORTED_RUNTIME_MODES],
    canSwitchRuntimeMode: false,
    requiresCliPath: false,
  };
}

export interface CursorHarnessAdapterOptions {
  readonly authPath: string;
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly store?: SdkCredentialStore;
  readonly catalogClient?: CursorCatalogClient;
  readonly catalogClientOptions?: CursorCatalogClientOptions;
  readonly backendUrl?: string;
  readonly loginFn?: CursorLoginFn;
  readonly onAuthChanged?: () => Promise<void> | void;
  readonly authTimeoutMs?: number;
  readonly urlWaitTimeoutMs?: number;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions | false;
}

export class CursorHarnessAdapter implements HarnessAdapter {
  readonly harnessId = "cursor" as const;

  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly store: SdkCredentialStore;
  private readonly catalogClient: CursorCatalogClient;
  private readonly fixedBackendUrl?: string;
  private readonly authManager: CursorAuthManager;

  private runtimeEnv: Readonly<Record<string, string>> | undefined;
  private lastSdkModels: readonly SDKModel[] = [];

  constructor(options: CursorHarnessAdapterOptions) {
    this.getEnv = options.getEnv ?? (() => process.env);
    this.store =
      options.store ??
      new CursorFileCredentialStore(options.authPath, {
        ...(options.diskSpaceCheck !== undefined ? { diskSpaceCheck: options.diskSpaceCheck } : {}),
      });
    this.catalogClient =
      options.catalogClient ?? new CursorCatalogClient(options.catalogClientOptions);
    if (options.backendUrl !== undefined) {
      this.fixedBackendUrl = options.backendUrl;
    }

    this.authManager = new CursorAuthManager({
      store: this.store,
      catalogClient: this.catalogClient,
      hasApiKeyOverride: () => hasCursorApiKeyOverride(this.getEnv(), this.runtimeEnv),
      getBackendUrl: () => this.resolveBackendUrl(),
      ...(options.loginFn !== undefined ? { loginFn: options.loginFn } : {}),
      ...(options.onAuthChanged !== undefined ? { onAuthChanged: options.onAuthChanged } : {}),
      ...(options.authTimeoutMs !== undefined ? { authTimeoutMs: options.authTimeoutMs } : {}),
      ...(options.urlWaitTimeoutMs !== undefined
        ? { urlWaitTimeoutMs: options.urlWaitTimeoutMs }
        : {}),
    });
  }

  private resolveBackendUrl(storedBackendUrl?: string): string | undefined {
    const candidate =
      this.fixedBackendUrl ??
      this.runtimeEnv?.CURSOR_BACKEND_URL ??
      this.getEnv().CURSOR_BACKEND_URL ??
      storedBackendUrl;
    const trimmed = candidate?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  getDefaultCapabilities(): HarnessCapabilities {
    return createDefaultCursorCapabilities();
  }

  supportsStrategy(
    _caps: HarnessCapabilities,
    runtime: RuntimeMode,
    _interaction: InteractionMode,
  ): boolean {
    return CURSOR_SUPPORTED_RUNTIME_MODES.includes(runtime);
  }

  configureRuntime(config: HarnessRuntimeConfigOverride): void {
    this.runtimeEnv = config.env;
  }

  getCachedSdkModels(): readonly SDKModel[] {
    return this.lastSdkModels;
  }

  async probe(options?: HarnessProbeOptions): Promise<HarnessProbeResult> {
    const credential = await resolveCursorCredential({
      store: this.store,
      processEnv: this.getEnv(),
      ...(this.runtimeEnv !== undefined ? { runtimeEnv: this.runtimeEnv } : {}),
    });

    const backendUrl = this.resolveBackendUrl(credential?.backendUrl);
    const outcome = await probeCursorCatalog({
      client: this.catalogClient,
      credential,
      ...(backendUrl !== undefined ? { backendUrl } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });

    if (outcome.sdkModels.length > 0) {
      this.lastSdkModels = outcome.sdkModels;
    }

    return {
      status: outcome.status,
      ...(outcome.statusMessage !== undefined ? { statusMessage: outcome.statusMessage } : {}),
      version: outcome.version,
      ...(outcome.authSource !== undefined ? { authSource: outcome.authSource } : {}),
      ...(outcome.account !== undefined ? { account: outcome.account } : {}),
      models: outcome.models,
      ...(outcome.detectedDefaultModel !== undefined
        ? { detectedDefaultModel: outcome.detectedDefaultModel }
        : {}),
      ...(outcome.detectedDefaultThinkingLevel !== undefined
        ? { detectedDefaultThinkingLevel: outcome.detectedDefaultThinkingLevel }
        : {}),
      capabilities: this.getDefaultCapabilities(),
    };
  }

  async startAuth(): Promise<HarnessAuthStartResult> {
    return this.authManager.start();
  }

  pollAuth(loginId: string): HarnessAuthPollResult {
    return this.authManager.poll(loginId);
  }

  cancelAuth(loginId?: string): HarnessAuthCancelResult {
    return this.authManager.cancel(loginId);
  }

  async logoutAuth(): Promise<HarnessAuthLogoutResult> {
    return this.authManager.logout();
  }

  async createSession(_input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
    throw new Error("Grok Build session execution is not yet implemented (tracked in T2 / #176)");
  }

  async resumeSession(_input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
    throw new Error("Grok Build session execution is not yet implemented (tracked in T2 / #176)");
  }

  async prompt(
    _input: HarnessPromptInput,
    _callbacks: HarnessPromptCallbacks,
  ): Promise<HarnessPromptResult> {
    throw new Error("Grok Build session execution is not yet implemented (tracked in T2 / #176)");
  }

  async cancel(_sessionId: string, _harnessSessionId: string): Promise<void> {
    // Session execution arrives in T2 (#176).
  }

  async unloadSession(_sessionId: string): Promise<void> {
    // Session execution arrives in T2 (#176).
  }

  isSessionLoaded(_sessionId: string): boolean {
    return false;
  }

  async dispose(): Promise<void> {
    this.authManager.dispose();
  }
}
