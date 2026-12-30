import type { CodingSession, SessionStrategyUpdateParams } from "@koto/protocol";

type Patch = Omit<SessionStrategyUpdateParams, "sessionId">;
type Waiter = ReturnType<typeof Promise.withResolvers<CodingSession>>;
interface Batch {
  patch: Patch;
  callers: Waiter[];
}
interface Queue {
  current: Batch;
  next?: Batch;
}

// A level belongs to the model selected at the time of the edit. Let the
// Machine choose a default unless the new model has its own explicit level.
function mergePatch(previous: Patch, next: Patch): Patch {
  const merged = { ...previous, ...next };
  if (next.model !== undefined && next.contextWindow === undefined) delete merged.contextWindow;
  if (next.model !== undefined && next.thinkingLevel === undefined) delete merged.thinkingLevel;
  return merged;
}

/** One in-flight RPC per session. Optimistic values never enter the durable cache. */
export class SessionStrategies {
  private readonly queues = new Map<string, Queue>();

  visible(session: CodingSession) {
    const queue = this.queues.get(session.sessionId);
    if (!queue) return session;
    const patch = queue.next
      ? mergePatch(queue.current.patch, queue.next.patch)
      : queue.current.patch;
    if (patch.model && patch.model !== session.model)
      return {
        ...session,
        contextWindow: undefined,
        availableThinkingLevels: undefined,
        thinkingLevel: undefined,
        ...patch,
      };
    return { ...session, ...patch };
  }

  async waitForSave(id: string) {
    for (let queue = this.queues.get(id); queue; queue = this.queues.get(id)) {
      await Promise.all(
        [...queue.current.callers, ...(queue.next?.callers ?? [])].map((c) => c.promise),
      );
    }
  }

  saving(id: string) {
    return this.queues.has(id);
  }

  update(
    id: string,
    patch: Patch,
    commit: (patch: Patch) => Promise<CodingSession>,
    publish: () => void,
  ) {
    const caller = Promise.withResolvers<CodingSession>();
    const queue = this.queues.get(id);
    if (queue) {
      queue.next ??= { patch: {}, callers: [] };
      const next = queue.next;
      next.patch = mergePatch(next.patch, patch);
      next.callers.push(caller);
    } else {
      const pending: Queue = { current: { patch, callers: [caller] } };
      this.queues.set(id, pending);
      void this.run(id, pending, commit, publish);
    }
    publish();
    return caller.promise;
  }

  private async run(
    id: string,
    queue: Queue,
    commit: (patch: Patch) => Promise<CodingSession>,
    publish: () => void,
  ) {
    while (true) {
      const { patch, callers } = queue.current;
      try {
        const result = await commit(patch);
        for (const c of callers) c.resolve(result);
      } catch (error) {
        for (const c of callers) c.reject(error);
      }
      if (!queue.next) break;
      queue.current = queue.next;
      delete queue.next;
      publish();
    }
    this.queues.delete(id);
    publish();
  }
}
