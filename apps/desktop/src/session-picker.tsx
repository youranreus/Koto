import { Button, ContextMenu, Dialog, DropdownMenu, Icon, Input, Keycap } from "@koto/design";
import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useState } from "react";
import styles from "./session-picker.module.css";
import {
  type SessionAction,
  type SessionItem,
  searchSessions,
  sessionKey,
} from "./session-search.ts";

type Common = {
  items: readonly SessionItem[];
  selected: SessionItem | undefined;
  onSelect: (item: SessionItem) => void;
  busy: boolean;
};
type DialogProps = Common & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  systemPanelOpen?: boolean;
};
type SidebarProps = Common & {
  assistantName?: string;
  onSource?: (id: string) => void;
  onManage: (action: SessionAction, item: SessionItem) => void;
};

function Summary({ item, expanded = false }: { item: SessionItem; expanded?: boolean }) {
  const subtitle = [item.project, item.machine, ...(expanded ? [item.branch, item.tool] : [])]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className={styles.summary} title={[item.title, subtitle, item.path].join("\n")}>
      <bdi>{item.title || "未命名会话"}</bdi>
      <small>
        {!item.online ? "离线 · " : item.running ? "运行中 · " : ""}
        {subtitle}
      </small>
    </span>
  );
}

function SessionRow({
  item,
  selected,
  busy,
  onManage,
  assistantName,
  onSource,
  onSelect,
}: Omit<SidebarProps, "items"> & { item: SessionItem }) {
  const source = item.sourceMindSessionId;
  const title = item.title || "未命名会话";
  const disabled = busy || !item.online;
  const current = selected && sessionKey(item) === sessionKey(selected);
  function actions(Menu: typeof ContextMenu | typeof DropdownMenu) {
    function command(action: SessionAction, label: string) {
      return (
        <Menu.Item
          disabled={disabled}
          onSelect={() => {
            if (!disabled) onManage(action, item);
          }}
        >
          {label}
        </Menu.Item>
      );
    }
    return (
      <>
        {command("rename", "重命名")}
        {item.settled ? command("reopen", "重新打开") : command("settle", "标记完成")}
        <Menu.Separator />
        {command("delete", "永久删除会话…")}
      </>
    );
  }
  return (
    <div className={styles.bar} data-active={Boolean(current)}>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild disabled={disabled}>
          <button
            type="button"
            className={styles.row}
            aria-current={current}
            disabled={busy}
            onClick={() => onSelect(item)}
          >
            <Summary item={item} />
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Content>{actions(ContextMenu)}</ContextMenu.Content>
      </ContextMenu.Root>
      {source && onSource && (
        <Button size="sm" variant="quiet" disabled={busy} onClick={() => onSource(source)}>
          {assistantName ?? "助理"}派发
        </Button>
      )}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            className={styles.more}
            variant="quiet"
            size="sm"
            aria-label={`管理${title}`}
            disabled={disabled}
          >
            <Icon name="more-horizontal" size="sm" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content>{actions(DropdownMenu)}</DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  );
}

export function SessionSidebar({ items, ...props }: SidebarProps) {
  const groups = useMemo(() => searchSessions(items, ""), [items]);
  const [expanded, setExpanded] = useState(false);
  const activeGroups = groups.filter((group) => group.id !== "settled");
  const settledGroup = groups.find((group) => group.id === "settled");
  const selected = props.selected;
  const settledSelected =
    settledGroup &&
    selected &&
    settledGroup.rows.some((row) => sessionKey(row) === sessionKey(selected));
  const settledVisible = Boolean(settledGroup && (expanded || settledSelected));
  return (
    <nav aria-label="会话" className={styles.nav}>
      <div className={styles.activeGroups}>
        {activeGroups.map((group) => (
          <section key={group.id}>
            <div className={styles.heading} data-attention={group.id === "attention" || undefined}>
              {group.title} · {group.rows.length}
            </div>
            {group.rows.map((item) => (
              <SessionRow key={sessionKey(item)} item={item} {...props} />
            ))}
          </section>
        ))}
        {!groups.length && <p className={styles.empty}>还没有会话，点击「新建会话」开始</p>}
      </div>
      {settledGroup && (
        <section className={styles.settledSection}>
          {!settledSelected ? (
            <Button
              variant="quiet"
              size="sm"
              className={styles.settledToggle}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <Icon size="xs" name={expanded ? "chevron-down" : "chevron-right"} />{" "}
              <span>{settledGroup.title}</span> · {settledGroup.rows.length}
            </Button>
          ) : (
            <div className={styles.heading}>
              {settledGroup.title} · {settledGroup.rows.length}
            </div>
          )}
          {settledVisible && (
            <div className={styles.settledList}>
              {settledGroup.rows.map((item) => (
                <SessionRow key={sessionKey(item)} item={item} {...props} />
              ))}
            </div>
          )}
        </section>
      )}
    </nav>
  );
}
export function SessionSearch(props: DialogProps) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Content
        className={styles.search}
        onEscapeKeyDown={(event) => {
          if (props.systemPanelOpen || event.isComposing || event.keyCode === 229)
            event.preventDefault();
        }}
      >
        <Dialog.Title>搜索会话</Dialog.Title>
        <SearchResults {...props} />
        <Dialog.Description className={styles.footer}>
          <Keycap>↑↓</Keycap>选择<Keycap>↵</Keycap>打开<Keycap>⌘1–9</Keycap>快速跳转
        </Dialog.Description>
      </Dialog.Content>
    </Dialog.Root>
  );
}

function SearchResults({
  items,
  selected,
  busy,
  onOpenChange,
  onSelect,
  systemPanelOpen,
}: DialogProps) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string>();
  const list = useId();
  const groups = useMemo(() => searchSessions(items, query), [items, query]);
  const rows = groups.flatMap((group) => group.rows);
  const scope = selected && sessionKey(selected);
  const [origin] = useState(scope);
  const first = rows[0] && sessionKey(rows[0]);
  useLayoutEffect(() => {
    if (origin !== scope) onOpenChange(false);
    else if (highlight === undefined && first !== undefined) setHighlight(first);
  }, [origin, scope, first, highlight, onOpenChange]);
  const active =
    highlight === undefined ? 0 : rows.findIndex((item) => sessionKey(item) === highlight);
  function choose(item: SessionItem | undefined) {
    if (!item || origin !== scope || busy || systemPanelOpen) return;
    onOpenChange(false);
    onSelect(item);
  }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (
      busy ||
      systemPanelOpen ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey
    )
      return;
    if (event.metaKey) {
      if (/^[1-9]$/.test(event.key)) {
        event.preventDefault();
        choose(rows[Number(event.key) - 1]);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(rows[active]);
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const before = active < 0 ? (event.key === "ArrowUp" ? 0 : -1) : active;
      const index = (before + (event.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length;
      const next = rows[index];
      if (next) {
        setHighlight(sessionKey(next));
        document.getElementById(`${list}-${index}`)?.scrollIntoView({ block: "nearest" });
      }
    }
  }
  let offset = 0;
  return (
    <>
      <Input
        role="combobox"
        aria-label="搜索会话"
        aria-controls={list}
        aria-expanded={true}
        aria-autocomplete="list"
        aria-activedescendant={rows[active] ? `${list}-${active}` : undefined}
        placeholder="会话、项目、路径、设备、分支或智能体"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(undefined);
          document.getElementById(list)?.scrollTo(0, 0);
        }}
        onKeyDown={keyDown}
      />
      <div role="listbox" id={list} aria-label="搜索结果" className={styles.results}>
        {groups.map((group) => (
          <fieldset aria-label={group.title} key={group.id}>
            <div className={styles.heading}>
              {group.title} · {group.rows.length}
            </div>
            {group.rows.map((item) => {
              const index = offset++;
              return (
                <button
                  className={styles.row}
                  key={sessionKey(item)}
                  type="button"
                  role="option"
                  id={`${list}-${index}`}
                  aria-selected={index === active}
                  tabIndex={-1}
                  disabled={busy}
                  onMouseMove={() => setHighlight(sessionKey(item))}
                  onClick={() => choose(item)}
                >
                  <Summary item={item} expanded />
                  {index < 9 && <Keycap>⌘{index + 1}</Keycap>}
                </button>
              );
            })}
          </fieldset>
        ))}
      </div>
      {!rows.length && (
        <p role="status">{items.length ? "没有匹配的会话" : "还没有会话，点击「新建会话」开始"}</p>
      )}
    </>
  );
}
