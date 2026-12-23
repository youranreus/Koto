import { type Completion, skillDisplayName } from "@koto/design";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CompletionQuery, DesktopBridge } from "../access.ts";

type Catalog = { items: Completion[]; fetchedAt: number };

export function useSkillCatalog(
  complete: DesktopBridge["complete"],
  target: CompletionQuery,
  path: string,
  ready: boolean,
) {
  const key = JSON.stringify([target, path]);
  const [cache, setCache] = useState(new Map<string, Catalog>());
  const catalog = cache.get(key);
  const [failedKey, setFailedKey] = useState<string>();
  const pending = useRef<symbol | undefined>(undefined);
  const refresh = useCallback(() => {
    if (!ready || !complete || pending.current) return;
    if (catalog && Date.now() - catalog.fetchedAt < 30_000) return;
    const request = Symbol(key);
    pending.current = request;
    setFailedKey((previous) => (previous === key ? undefined : previous));
    void complete(target)
      .then((choices) => {
        if (pending.current !== request) return;
        const items = choices.filter((choice) => choice.kind === "skill");
        const fetchedAt = Date.now();
        setCache((previous) => {
          const next = new Map(previous);
          next.delete(key);
          next.set(key, { items, fetchedAt });
          const oldest = next.keys().next().value;
          if (next.size > 16 && oldest !== undefined) next.delete(oldest);
          return next;
        });
      })
      .catch(() => {
        // Keep cached skills and allow plain text submission if discovery fails.
        if (pending.current === request) setFailedKey(key);
      })
      .finally(() => {
        if (pending.current === request) pending.current = undefined;
      });
  }, [catalog, complete, key, ready, target]);
  useEffect(() => {
    refresh();
    return () => {
      pending.current = undefined;
    };
  }, [refresh]);
  const labels = useMemo(
    () =>
      new Map<string, string>(
        catalog?.items.map(
          (item) => [item.label, item.displayName ?? skillDisplayName(item.label)] as const,
        ),
      ),
    [catalog],
  );
  return {
    labels,
    items: catalog?.items,
    refresh,
    failed: failedKey === key || !complete || !ready,
  };
}
