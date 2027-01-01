import type { FileTarget } from "./file-access.ts";

export const devChannel = "desktop:dev-service";
export type ServiceAction = { id: string } & (
  | { kind: "open"; url: string; target: FileTarget }
  | { kind: "bounds"; rect: Electron.Rectangle; visible: boolean }
  | { kind: "back" | "forward" | "reload" | "external" | "close" | "status" }
);
export type ServiceState = {
  back: boolean;
  forward: boolean;
  failed: boolean;
  loading: boolean;
  path: string;
};
export type ServiceBridge = (input: ServiceAction) => Promise<ServiceState | undefined>;
