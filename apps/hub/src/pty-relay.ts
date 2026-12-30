import { randomUUID } from "node:crypto";
import type { JsonObject, JsonValue } from "@koto/protocol";
import { createKotoError, KotoTransportError, type StreamMux } from "@koto/transport";
import type { ConnectedMachineHandle } from "./machine-proxy.ts";

// Each Machine shares a single Hub connection across paired clients. Bind both
// directions before spawn so even the shell's first prompt is routed privately.
export class PtyRelay {
  private readonly owners = new Map<string, { client: StreamMux; machine: StreamMux }>();

  async forward(
    identity: { mux: StreamMux; device: { deviceId: string } } | undefined,
    machine: ConnectedMachineHandle | undefined,
    method: string,
    params: JsonObject,
    request: (params: JsonObject) => Promise<JsonValue | undefined>,
  ): Promise<JsonValue | undefined> {
    if (identity?.mux.state !== "open") throw this.denied();
    const client = identity.mux;
    if (!machine?.allowRemoteTerminal) {
      // Keep policy denial and auditing in MachineProxyRouter.
      return request(params);
    }
    if (method === "pty.history") {
      if (typeof params.sessionId !== "string" || !params.sessionId) throw this.denied();
      return request({ ...params, hubDeviceId: identity.device.deviceId });
    }
    if (method !== "pty.spawn" && method !== "pty.attach") {
      const owner = typeof params.ptyId === "string" ? this.owners.get(params.ptyId) : undefined;
      if (owner?.client !== client || owner.machine !== machine.mux) throw this.denied();
      return request(params);
    }
    if (typeof params.sessionId !== "string" || !params.sessionId) throw this.denied();
    const id = `pty_${randomUUID().replaceAll("-", "")}`;
    const upstream = machine.mux.openPty(id);
    const downstream = client.openPty(id);
    this.owners.set(id, { client, machine: machine.mux });
    const unsubscribe = machine.mux.onChannelEphemeral(upstream.channel, (frame) => {
      if (frame.event === "pty.exited" && client.state === "open") client.sendEphemeral(frame);
    });
    upstream.onData((bytes) => downstream.send(bytes).catch(() => upstream.close()));
    downstream.onData((bytes) => upstream.send(bytes).catch(() => downstream.close()));
    upstream.onClose(({ error }) => {
      this.owners.delete(id);
      unsubscribe();
      downstream.close(error);
    });
    downstream.onClose(({ error }) => upstream.close(error));
    try {
      const result = await request({
        ...params,
        hubPtyId: id,
        hubDeviceId: identity.device.deviceId,
      });
      if (!result || typeof result !== "object" || Array.isArray(result) || result.ptyId !== id) {
        // An older Machine cannot use a reserved stream. End its orphaned shell.
        if (
          result &&
          typeof result === "object" &&
          !Array.isArray(result) &&
          typeof result.ptyId === "string"
        ) {
          void machine.mux.request("pty.close", { ptyId: result.ptyId }).catch(() => {});
        }
        throw this.denied();
      }
      return result;
    } catch (error) {
      upstream.close();
      throw error;
    }
  }

  private denied() {
    return new KotoTransportError(createKotoError("forbidden", "无法访问此终端", false));
  }
}
