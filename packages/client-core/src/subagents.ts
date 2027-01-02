import {
  type SubagentDetail,
  type SubagentItem,
  subagentListSchema,
  subagentPageSchema,
} from "@koto/protocol";
import type { LocalConnection } from "./types.ts";

export function subagents(
  connection: Pick<LocalConnection, "request">,
  session: { sessionId: string },
  assertCurrent: () => void,
) {
  const { sessionId } = session;
  const cache = new Map<
    string,
    { epochId: string; cursor: number; items: Map<string, SubagentItem> }
  >();
  const pending = new Map<string, Promise<SubagentDetail>>();
  async function read(threadId: string): Promise<SubagentDetail> {
    const prev = cache.get(threadId);
    let cursor = prev?.cursor ?? 0,
      epochId = prev?.epochId;
    const items = new Map(prev?.items);
    for (;;) {
      assertCurrent();
      const page = subagentPageSchema.parse(
        await connection.request("session.subagents", {
          sessionId,
          threadId,
          after: cursor,
          ...(epochId ? { epochId } : {}),
        }),
      );
      assertCurrent();
      if (page.summary.sessionId !== sessionId || page.summary.threadId !== threadId)
        throw Error("wrong_subagent");
      if (page.after === 0) items.clear();
      else if (page.after !== cursor || page.epochId !== epochId) throw Error("subagent_gap");
      if (page.cursor !== page.after + page.changes.length || (page.more && !page.changes.length))
        throw Error("subagent_gap");
      for (const { append, ...item } of page.changes) {
        const prior = items.get(item.id);
        items.set(
          item.id,
          append && prior ? { ...prior, ...item, text: prior.text + item.text } : item,
        );
      }
      cursor = page.cursor;
      epochId = page.epochId;
      if (!page.more) {
        cache.delete(threadId);
        cache.set(threadId, { cursor, epochId, items });
        if (cache.size > 8) cache.delete(cache.keys().next().value ?? "");
        const { summary, description, partial } = page;
        // A wait result can arrive before the native message or its last delta.
        // Keep both in the replay cache, hiding only the redundant wait result.
        const all = [...items.values()];
        const result = items.get("codex:result");
        const mirrored =
          result && all.some((i) => i.id.startsWith("text:") && i.text === result.text);
        return {
          summary,
          description,
          partial,
          ...(page.gap ? { gap: true } : {}),
          items: mirrored ? all.filter((i) => i !== result) : all,
        };
      }
    }
  }
  return {
    async list() {
      assertCurrent();
      const { summaries } = subagentListSchema.parse(
        await connection.request("session.subagents", { sessionId }),
      );
      assertCurrent();
      if (summaries.some((s) => s.sessionId !== sessionId)) throw Error("wrong_session");
      return summaries;
    },
    detail(threadId: string) {
      const current = pending.get(threadId);
      if (current) return current;
      const result = read(threadId).finally(() => pending.delete(threadId));
      pending.set(threadId, result);
      return result;
    },
  };
}
export type SubagentReader = ReturnType<typeof subagents>;
