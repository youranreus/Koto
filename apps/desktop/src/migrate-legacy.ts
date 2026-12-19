import { type HubCredentials, hubEnrollResponseSchema } from "@koto/client-core";
import { DesktopProfile } from "./profile.ts";

export const migrateLegacyFlag = "--koto-migrate-legacy";

type Cipher = Pick<
  Electron.SafeStorage,
  "isEncryptionAvailable" | "encryptString" | "decryptString"
>;

export interface LegacyMachineEntry {
  readonly machineId: string;
  readonly name: string;
}

export interface LegacyMigrationPayload {
  readonly credential: HubCredentials;
  readonly machines: readonly LegacyMachineEntry[];
}

export type LegacyMigrationResult =
  | {
      readonly status: "migrated";
      readonly hubId: string;
      readonly hubOrigin: string;
      readonly deviceId: string;
      readonly migratedMachines: number;
    }
  | {
      readonly status: "already_paired";
      readonly hubId: string;
      readonly hubOrigin: string;
      readonly sameHub: boolean;
    };

function isAllowedHubOrigin(url: URL): boolean {
  if (url.protocol === "https:") return true;
  if (
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1")
  ) {
    return true;
  }
  return false;
}

function isAllowedWsProtocol(url: URL, hubUrl: URL): boolean {
  if (hubUrl.protocol === "https:") return url.protocol === "wss:";
  return url.protocol === "ws:" || url.protocol === "wss:";
}

function parseMachines(raw: unknown): LegacyMachineEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LegacyMachineEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const machineId =
      "machineId" in item && typeof item.machineId === "string" ? item.machineId.trim() : "";
    const name = "name" in item && typeof item.name === "string" ? item.name.trim() : "";
    if (!machineId || !name || seen.has(machineId)) continue;
    seen.add(machineId);
    out.push({ machineId, name });
  }
  return out;
}

export function parseLegacyMigrationPayload(rawJson: string): LegacyMigrationPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw Error("invalid_migration_json");
  }

  const candidate =
    parsed &&
    typeof parsed === "object" &&
    "credential" in parsed &&
    typeof parsed.credential === "object"
      ? (parsed as { credential: unknown; machines?: unknown }).credential
      : parsed;

  const auth = hubEnrollResponseSchema.parse(candidate);
  if (auth.role !== "client") {
    throw Error("invalid_legacy_role: expected client credential");
  }

  const hubUrl = new URL(auth.hubUrl);
  if (!isAllowedHubOrigin(hubUrl)) {
    throw Error("invalid_hub_url: expected https origin");
  }
  const wsUrl = new URL(auth.wsUrl);
  if (!isAllowedWsProtocol(wsUrl, hubUrl)) {
    throw Error("invalid_ws_url: protocol mismatch");
  }

  const machines =
    parsed && typeof parsed === "object" && "machines" in parsed
      ? parseMachines((parsed as { machines?: unknown }).machines)
      : [];

  return {
    credential: { ...auth, role: "client" },
    machines,
  };
}

export function importLegacyPairing(
  connectionsDir: string,
  cipher: Cipher,
  rawJson: string,
  options: { force?: boolean } = {},
): LegacyMigrationResult {
  const { credential, machines } = parseLegacyMigrationPayload(rawJson);
  const hubOrigin = new URL(credential.hubUrl).origin;
  const profile = new DesktopProfile(connectionsDir, cipher);

  if (profile.current.pairing && !options.force) {
    return {
      status: "already_paired",
      hubId: profile.current.pairing.hubId,
      hubOrigin,
      sameHub: profile.current.pairing.hubId === credential.hubId,
    };
  }

  profile.pair(credential);
  const nextMachines =
    profile.current.machines.length > 0
      ? profile.current.machines
      : machines.map((m) => ({ machineId: m.machineId, name: m.name }));

  profile.save({
    ...profile.current,
    setupComplete: true,
    machines: nextMachines,
  });

  return {
    status: "migrated",
    hubId: credential.hubId,
    hubOrigin,
    deviceId: credential.deviceId,
    migratedMachines: nextMachines.length,
  };
}
