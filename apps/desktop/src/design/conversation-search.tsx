import { Button, Icon, Input, Keycap } from "@koto/design";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import logo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";
import { type SessionItem, searchSessions, sessionKey } from "../session-search.ts";
import { HarnessMark } from "./harness-meta.tsx";
import { openingMessage, type Session, type Workspace } from "./scenes.ts";

export function ConversationSearch({
  name,
  sessions,
  spaces,
  select,
  live,
  searchItems,
  activeScope,
  busy,
  hasAssistant,
  onClose,
}: {
  name: string;
  sessions: Session[];
  spaces: Record<string, Workspace>;
  select: (id: string) => void;
  live?: boolean | undefined;
  searchItems?: readonly SessionItem[] | undefined;
  activeScope?: string | undefined;
  busy?: boolean | undefined;
  hasAssistant?: boolean | undefined;
  onClose?: (() => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [originScope] = useState(activeScope);

  // Invalidate stale search overlay whenever the active session/scope changes externally.
  useLayoutEffect(() => {
    if (live && originScope !== activeScope) {
      onClose?.();
    }
  }, [live, originScope, activeScope, onClose]);

  const term = query.trim().toLowerCase();
  const liveShortcuts = useMemo(() => {
    if (!live) return [];
    const items: { id: "mind" | "kanban"; title: string; detail: string }[] = [
      { id: "mind", title: name, detail: `${name}会话` },
      ...(hasAssistant
        ? [{ id: "kanban" as const, title: "任务看板", detail: "跨设备任务管理" }]
        : []),
    ];
    return items.filter(
      (item) =>
        !term ||
        item.title.toLowerCase().includes(term) ||
        item.detail.toLowerCase().includes(term),
    );
  }, [live, name, hasAssistant, term]);
  const liveGroups = useMemo(
    () => (live && searchItems ? searchSessions(searchItems, query) : []),
    [live, searchItems, query],
  );
  const liveFlat = useMemo(() => liveGroups.flatMap((group) => group.rows), [liveGroups]);
  const previewResults = useMemo(() => {
    if (live) return [];
    return [
      { id: "mind", title: name, detail: "主对话" },
      ...sessions.map((s) => ({
        id: s.id,
        title: s.title,
        detail: [s.project.name, s.project.device, s.tool].join(" · "),
      })),
    ].flatMap((row) => {
      if ([row.title, row.detail].some((value) => value.toLowerCase().includes(term))) return [row];
      const space = spaces[row.id];
      const searchable = [
        openingMessage(row.id),
        ...(space?.messages ?? []),
        ...(space?.assistantMessages.map((m) => m.text) ?? []),
        ...(space?.codingTurns.flatMap((t) => [
          t.userText,
          ...t.items.map((item) => (item.kind === "markdown" ? item.text : item.label)),
        ]) ?? []),
      ];
      const match = searchable.find((text) => text.toLowerCase().includes(term));
      return match ? [{ ...row, detail: `${row.detail} · ${match}` }] : [];
    });
  }, [live, name, sessions, spaces, term]);

  const totalCount = live ? liveShortcuts.length + liveFlat.length : previewResults.length;
  const clampedIndex = totalCount > 0 ? Math.min(index, totalCount - 1) : 0;

  function update(value: string) {
    setQuery(value);
    setIndex(0);
    document.getElementById(listId)?.scrollTo(0, 0);
  }
  function move(next: number) {
    setIndex(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
  }
  function chooseAt(targetIdx: number) {
    if (live) {
      if (busy || originScope !== activeScope) return;
      if (targetIdx < liveShortcuts.length) {
        const shortcut = liveShortcuts[targetIdx];
        if (shortcut) select(shortcut.id);
        return;
      }
      const item = liveFlat[targetIdx - liveShortcuts.length];
      if (!item) return;
      select(item.sessionId);
      return;
    }
    const row = previewResults[targetIdx];
    if (row) select(row.id);
  }

  let liveRowCursor = 0;

  return (
    <>
      <div className="searchField">
        <Icon name="search" />
        <Input
          ref={input}
          autoFocus
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-label={live ? "搜索会话" : "搜索对话"}
          aria-controls={listId}
          aria-activedescendant={totalCount ? `${listId}-${clampedIndex}` : undefined}
          placeholder={live ? "按标题、项目、路径、设备、分支或智能体筛选…" : "搜索对话…"}
          value={query}
          onChange={(e) => update(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || !totalCount) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              move((clampedIndex + (e.key === "ArrowDown" ? 1 : -1) + totalCount) % totalCount);
            } else if (e.key === "Enter" || ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key))) {
              const targetIdx = e.key === "Enter" ? clampedIndex : Number(e.key) - 1;
              if (targetIdx >= 0 && targetIdx < totalCount) {
                e.preventDefault();
                chooseAt(targetIdx);
              }
            }
          }}
        />
        {query && (
          <Button
            aria-label="清除搜索"
            variant="ghost"
            size="sm"
            shape="circle"
            onClick={() => {
              update("");
              input.current?.focus();
            }}
          >
            <Icon name="circle-x" />
          </Button>
        )}
      </div>
      <div
        className="searchResults koto-scroll-area"
        id={listId}
        role="listbox"
        aria-label={live ? "会话" : "对话"}
        data-session-search-list="true"
      >
        {live ? (
          <>
            {liveShortcuts.length > 0 && (
              <div data-search-group="快捷入口">
                <h4>快捷入口（{liveShortcuts.length}）</h4>
                {liveShortcuts.map((shortcut) => {
                  const flatIdx = liveRowCursor++;
                  return (
                    <div
                      role="option"
                      tabIndex={-1}
                      aria-selected={clampedIndex === flatIdx}
                      aria-disabled={busy || undefined}
                      key={shortcut.id}
                      id={`${listId}-${flatIdx}`}
                      data-search-session-id={shortcut.id}
                      onMouseMove={() => setIndex(flatIdx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => chooseAt(flatIdx)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") chooseAt(flatIdx);
                      }}
                    >
                      {shortcut.id === "mind" ? (
                        <img src={logo} width="20" height="20" alt="" />
                      ) : (
                        <Icon name="columns-2" size="base" />
                      )}
                      <div>
                        <strong>{shortcut.title}</strong>
                        <small>{shortcut.detail}</small>
                      </div>
                      {shortcut.id === "mind" ? <Keycap>⌘1</Keycap> : <Keycap>⇧⌘K</Keycap>}
                    </div>
                  );
                })}
              </div>
            )}
            {liveGroups.map((group) => (
              <div key={group.id} data-search-group={group.title}>
                <h4>
                  {group.title}（{group.rows.length}）
                </h4>
                {group.rows.map((item) => {
                  const flatIdx = liveRowCursor++;
                  const subtitle = [item.project, item.machine, item.branch, item.tool]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <div
                      role="option"
                      tabIndex={-1}
                      aria-selected={clampedIndex === flatIdx}
                      aria-disabled={busy || undefined}
                      key={sessionKey(item)}
                      id={`${listId}-${flatIdx}`}
                      data-search-session-id={item.sessionId}
                      data-offline={!item.online ? "true" : undefined}
                      title={[item.title, subtitle, item.path].filter(Boolean).join("\n")}
                      onMouseMove={() => setIndex(flatIdx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => chooseAt(flatIdx)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") chooseAt(flatIdx);
                      }}
                    >
                      <HarnessMark tool={item.tool} size={20} decorative />
                      <div>
                        <strong>
                          {item.title || "未命名会话"}
                          {!item.online && <span className="searchOfflineTag">离线</span>}
                        </strong>
                        <small>
                          {item.running ? "工作中 · " : ""}
                          {subtitle}
                        </small>
                        <small className="searchPathLine">{item.path}</small>
                      </div>
                      {flatIdx < 9 && <Keycap>⌘{flatIdx + 1}</Keycap>}
                    </div>
                  );
                })}
              </div>
            ))}
          </>
        ) : (
          <>
            <h4>对话</h4>
            {previewResults.map((row, i) => (
              <div
                role="option"
                tabIndex={-1}
                aria-selected={clampedIndex === i}
                key={row.id}
                id={`${listId}-${i}`}
                onMouseMove={() => setIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => chooseAt(i)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") chooseAt(i);
                }}
              >
                {row.id === "mind" ? (
                  <img src={logo} width="28" height="28" alt="" />
                ) : (
                  <Icon name="message-square" size="lg" />
                )}
                <div>
                  <strong>{row.title}</strong>
                  <small>{row.detail}</small>
                </div>
                {i < 9 && <Keycap>⌘{i + 1}</Keycap>}
              </div>
            ))}
          </>
        )}
      </div>
      {!totalCount && (
        <p className="empty" role="status">
          {live ? "没有匹配的会话" : "没有匹配的对话"}
        </p>
      )}
    </>
  );
}
