import {
  codingSessionSchema,
  type EventFrame,
  type HubDirectorySnapshot,
  hubDirectorySnapshotSchema,
  hubResyncRequiredPayloadSchema,
  hubSubscribeAckResultSchema,
  machineStateSchema,
  projectSchema,
} from "@koto/protocol";
import { DEFAULT_RPC_TIMEOUT_MS, EVENTS_CHANNEL, type StreamMux } from "@koto/transport";

type Directory = HubDirectorySnapshot;

export function sameScope(ids: string[] | undefined, excluded: ReadonlySet<string>) {
  return (ids?.length ?? 0) === excluded.size && [...excluded].every((id) => ids?.includes(id));
}

function advance(base: Directory, hubSeq: number): Directory {
  return { ...base, hubSeq, hub: { ...base.hub, hubSeq } };
}

// Unknown events may change optional directory fields. Use an authoritative
// snapshot in that case instead of committing a cursor over a partial update.
export function applyDirectoryEvent(base: Directory, frame: EventFrame): Directory | undefined {
  const next = advance(base, frame.seq);
  const { payload } = frame;
  switch (frame.event) {
    case "machine.connected":
    case "machine.disconnected":
    case "machine.status_changed": {
      const machine = machineStateSchema.parse(payload.machine);
      const old = base.machines.find((m) => m.machineId === machine.machineId);
      next.machines = [...base.machines.filter((m) => m.machineId !== machine.machineId), machine];
      next.hub.connectedMachineCount = Math.max(
        0,
        base.hub.connectedMachineCount +
          Number(machine.status === "online") -
          Number(old?.status === "online"),
      );
      break;
    }
    case "project.registered":
    case "project.updated": {
      const project = projectSchema.parse(payload.project);
      next.projects = [
        ...base.projects.filter(
          (p) => p.projectId !== project.projectId || p.machineId !== project.machineId,
        ),
        project,
      ];
      break;
    }
    case "project.removed":
      if (typeof payload.machineId !== "string" || typeof payload.projectId !== "string") return;
      next.projects = base.projects.filter(
        (p) => p.projectId !== payload.projectId || p.machineId !== payload.machineId,
      );
      next.sessions = (base.sessions ?? []).filter(
        (s) => s.projectId !== payload.projectId || s.machineId !== payload.machineId,
      );
      break;
    case "session.created":
    case "session.updated": {
      const session = codingSessionSchema.parse(payload.session);
      next.sessions = [
        ...(base.sessions ?? []).filter(
          (s) => s.sessionId !== session.sessionId || s.machineId !== session.machineId,
        ),
        session,
      ];
      break;
    }
    case "session.deleted":
      if (typeof payload.machineId !== "string" || typeof payload.sessionId !== "string") return;
      next.sessions = (base.sessions ?? []).filter(
        (s) => s.sessionId !== payload.sessionId || s.machineId !== payload.machineId,
      );
      break;
    case "read.updated":
    case "device.enrolled":
      break;
    default:
      return;
  }
  return next;
}

export async function subscribeDirectory(
  mux: StreamMux,
  excluded: ReadonlySet<string>,
  base?: Directory,
) {
  const id = crypto.randomUUID();
  const excludeMachineIds = [...excluded];
  const replay = await new Promise<Directory | undefined>((resolve, reject) => {
    let offEvent = () => {};
    const timer = setTimeout(() => fail(Error("hub_subscription_timeout")), DEFAULT_RPC_TIMEOUT_MS);
    const offClose = mux.onClose(() => fail(Error("hub_disconnected")));
    const off = mux.onControlFrame((frame) => {
      if (frame.type !== "res" || frame.id !== id) return;
      try {
        if (frame.error?.code === "resync_required") {
          const result = hubResyncRequiredPayloadSchema.parse(frame.error.details);
          if (
            result.expectedEpochId !== result.snapshot.epochId ||
            result.latestHubSeq !== result.snapshot.hubSeq
          )
            throw Error("invalid_hub_snapshot");
          return finish(result.snapshot);
        }
        const ack = hubSubscribeAckResultSchema.parse(frame.result);
        if (!base || ack.epochId !== base.epochId || !sameScope(ack.excludedMachineIds, excluded))
          throw Error("invalid_hub_cursor");
        let remaining = ack.replayCount ?? 0;
        const distance = ack.hubSeq - base.hubSeq;
        if (
          distance < remaining ||
          (ack.mode === "up_to_date" ? distance !== 0 : ack.replayCount === undefined) ||
          (!excluded.size && distance !== remaining)
        )
          throw Error("invalid_hub_replay");
        // Exclusions filter frames, not the Hub's global sequence. Even an
        // empty replay can advance the cursor across hidden events.
        if (!remaining) return finish(advance(base, ack.hubSeq));
        let seq = base.hubSeq;
        let next: Directory | undefined = base;
        offEvent = mux.onEvent((event) => {
          if (event.channel !== EVENTS_CHANNEL) return;
          if (event.epochId !== ack.epochId || event.seq <= seq || event.seq > ack.hubSeq)
            return fail(Error("invalid_hub_replay"));
          seq = event.seq;
          try {
            if (next) next = applyDirectoryEvent(next, event);
            if (--remaining === 0) finish(next && advance(next, ack.hubSeq));
          } catch (error) {
            fail(error);
          }
        });
      } catch (error) {
        fail(error);
      }
    });
    function cleanup() {
      clearTimeout(timer);
      offClose();
      offEvent();
      off();
    }
    function finish(next: Directory | undefined) {
      cleanup();
      resolve(next);
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    void mux
      .subscribe({
        id,
        channel: EVENTS_CHANNEL,
        ...(base ? { epochId: base.epochId, afterSeq: base.hubSeq } : {}),
        ...(excludeMachineIds.length ? { excludeMachineIds } : {}),
      })
      .catch(fail);
  });
  return (
    replay ??
    hubDirectorySnapshotSchema.parse(
      await mux.request("hub.directory.snapshot", { excludeMachineIds }),
    )
  );
}
