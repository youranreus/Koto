import { Button, Icon, Input, Keycap } from "@koto/design";
import { useId, useRef, useState } from "react";
import logo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";
import { openingMessage, type Session, type Workspace } from "./scenes.ts";

export function ConversationSearch({
  name,
  sessions,
  spaces,
  select,
}: {
  name: string;
  sessions: Session[];
  spaces: Record<string, Workspace>;
  select: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const term = query.trim().toLowerCase();
  const results = [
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
  function update(value: string) {
    setQuery(value);
    setIndex(0);
    document.getElementById(listId)?.scrollTo(0, 0);
  }
  function move(next: number) {
    setIndex(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
  }
  return (
    <>
      <div className="searchField">
        <Icon name="search" />
        <Input
          ref={input}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-label="搜索对话"
          aria-controls={listId}
          aria-activedescendant={results.length ? `${listId}-${index}` : undefined}
          placeholder="搜索对话…"
          value={query}
          onChange={(e) => update(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !results.length) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              move((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
            } else if (e.key === "Enter" || ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key))) {
              const row = results[e.key === "Enter" ? index : Number(e.key) - 1];
              if (row) {
                e.preventDefault();
                select(row.id);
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
      <div className="searchResults koto-scroll-area" id={listId} role="listbox" aria-label="对话">
        <h4>对话</h4>
        {results.map((row, i) => (
          <div
            role="option"
            tabIndex={-1}
            aria-selected={index === i}
            key={row.id}
            id={`${listId}-${i}`}
            onMouseMove={() => setIndex(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(row.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter") select(row.id);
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
      </div>
      {!results.length && (
        <p className="empty" role="status">
          没有匹配的对话
        </p>
      )}
    </>
  );
}
