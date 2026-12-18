export interface DevRuntimeMeta {
  readonly mode: "desktop:dev";
  readonly instance: string;
  readonly harnessMode: "test" | "real";
  readonly workspaceDir: string;
  readonly discoveryHome: string;
  readonly desktopDataDir: string;
  readonly homeUrl: string;
}

export interface DevRuntimeControl {
  getInfo(): Promise<DevRuntimeMeta>;
}
