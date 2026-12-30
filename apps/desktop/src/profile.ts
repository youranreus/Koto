import { createHash } from "node:crypto";
import { type HubCredentials, hubEnrollResponseSchema, PrivateJsonFile } from "@koto/client-core";
import type { Device, Mode } from "./access.ts";
import { type Editor, editors } from "./settings-access.ts";

type Cipher = Pick<
  Electron.SafeStorage,
  "isEncryptionAvailable" | "encryptString" | "decryptString"
>;
interface Pairing {
  hubId: string;
  scope: string;
  hubScope?: string;
  sealed: string;
}
type Preferences = {
  setupComplete?: true;
  editor?: Editor;
  localCache?: string;
  servicePaused?: true | undefined;
  mode?: Mode | undefined;
  localId?: string | undefined;
  localFormFactor?: Device["formFactor"];
  machines: Pick<Device, "machineId" | "name" | "formFactor">[];
  selected?: string | undefined;
  pairing?: Pairing | undefined;
};
function string(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}
function preferences(value: unknown): Preferences {
  const p = value as Preferences;
  if (
    !p ||
    (p.editor !== undefined && !Object.hasOwn(editors, p.editor)) ||
    (p.servicePaused !== undefined && p.servicePaused !== true) ||
    (p.localCache !== undefined &&
      (!string(p.localCache) || !/^local-[0-9a-f-]{36}$/.test(p.localCache))) ||
    (p.setupComplete !== undefined && p.setupComplete !== true) ||
    !Array.isArray(p.machines) ||
    !p.machines.every((m) => m && string(m.machineId) && string(m.name)) ||
    (p.mode !== undefined && !["embedded", "cli", "remote"].includes(p.mode)) ||
    (p.localId !== undefined && !string(p.localId)) ||
    (p.selected !== undefined && !string(p.selected)) ||
    (p.pairing !== undefined &&
      (!p.pairing ||
        !string(p.pairing.hubId) ||
        !string(p.pairing.scope) ||
        !string(p.pairing.sealed)))
  )
    throw Error("invalid_preferences");
  return p;
}
// Older profiles keyed history by Hub alone. Preserve their original scope
// until re-pairing, then isolate pending actions by authenticated client.
function namespace(auth: HubCredentials, legacy = false) {
  return createHash("sha256")
    .update(
      JSON.stringify([new URL(auth.hubUrl).origin, auth.hubId, ...(legacy ? [] : [auth.deviceId])]),
    )
    .digest("hex");
}
export class DesktopProfile {
  private readonly file: PrivateJsonFile<Preferences>;
  private readonly cipher: Cipher;
  private state: Preferences;
  private auth: HubCredentials | undefined;
  constructor(directory: string, cipher: Cipher) {
    this.file = new PrivateJsonFile(directory, "desktop.json", preferences);
    this.cipher = cipher;
    this.state = this.file.load() ?? { machines: [] };
    const pairing = this.state.pairing;
    if (!pairing) return;
    try {
      if (!cipher.isEncryptionAvailable()) return;
      const auth = hubEnrollResponseSchema.parse(
        JSON.parse(cipher.decryptString(Buffer.from(pairing.sealed, "base64"))),
      );
      if (auth.role !== "client" || auth.hubId !== pairing.hubId) return;
      const client = { ...auth, role: "client" as const };
      if (namespace(client) === pairing.scope || namespace(client, true) === pairing.scope)
        this.auth = client;
    } catch {
      // Preserve the directory and ciphertext so a failed keychain read never
      // erases drafts, switches to a different Hub or falls back to plaintext.
    }
  }
  get credentials() {
    return this.auth;
  }
  get current() {
    return this.state;
  }
  save(next: Preferences) {
    if (JSON.stringify(this.state) === JSON.stringify(next)) return;
    this.file.save(next);
    this.state = next;
  }
  available() {
    return this.cipher.isEncryptionAvailable();
  }
  unpair() {
    this.save({ ...this.state, pairing: undefined, machines: [], selected: undefined });
    this.auth = undefined;
  }
  pair(auth: HubCredentials) {
    if (!this.available()) throw Error("unavailable");
    const scope = namespace(auth);
    const hubScope = namespace(auth, true);
    const sealed = this.cipher.encryptString(JSON.stringify(auth)).toString("base64");
    this.save({
      ...this.state,
      ...(hubScope === (this.state.pairing?.hubScope ?? this.state.pairing?.scope)
        ? {}
        : { selected: undefined, machines: [] }),
      pairing: { scope, hubScope, hubId: auth.hubId, sealed },
    });
    this.auth = auth;
  }
}
