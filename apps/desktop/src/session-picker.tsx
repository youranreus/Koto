import {
  ContextMenu,
  Dialog,
  DropdownMenu,
  Icon,
  type IconName,
  Input,
  Keycap,
} from "@koto/design";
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

function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 172800) return "昨天";
  if (diffSec < 2592000) return `${Math.floor(diffSec / 86400)} 天前`;
  if (diffSec < 31536000) return `${Math.floor(diffSec / 2592000)} 个月前`;
  return `${Math.floor(diffSec / 31536000)} 年前`;
}

function harnessIconName(tool: string | undefined): IconName {
  const lower = tool?.trim().toLowerCase() ?? "";
  if (lower.includes("claude")) return "sparkles";
  if (lower.includes("codex")) return "code";
  return "cpu";
}

function SearchSummary({ item }: { item: SessionItem }) {
  const subtitle = [item.project, item.machine, item.branch, item.tool].filter(Boolean).join(" · ");
  return (
    <span className={styles.searchSummary} title={[item.title, subtitle, item.path].join("\n")}>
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
  const current = Boolean(selected && sessionKey(item) === sessionKey(selected));
  const subtitle = [item.project, item.machine, !item.online ? "离线" : undefined]
    .filter(Boolean)
    .join(" · ");
  const relTime = formatRelativeTime(item.updatedAt);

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
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={disabled}>
        <div
          className={styles.row}
          data-active={current || undefined}
          data-session-row=""
          title={[title, subtitle, item.path].filter(Boolean).join("\n")}
        >
          <button
            type="button"
            className={styles.rowButton}
            aria-current={current || undefined}
            disabled={busy}
            onClick={() => onSelect(item)}
          >
            <span className={styles.rowTop}>
              <span className={styles.rowTitle}>
                <bdi>{title}</bdi>
              </span>
              {relTime && <time className={styles.rowTime}>{relTime}</time>}
            </span>
            <span className={styles.rowMeta}>
              <span className={styles.rowSubtitle}>{subtitle}</span>
              {item.attention ? (
                <span className={styles.attentionIcon} title="需要关注">
                  <Icon name="circle-alert" size="xs" label="需要关注" />
                </span>
              ) : item.running ? (
                <span className={styles.runningDot} role="img" aria-label="运行中" title="运行中" />
              ) : null}
              {item.tool && (
                <span className={styles.toolIcon} aria-hidden="true" title={item.tool}>
                  <Icon name={harnessIconName(item.tool)} size="xs" />
                </span>
              )}
            </span>
          </button>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.quickButton}
              disabled={disabled}
              aria-label={item.settled ? `重新打开${title}` : `标记完成${title}`}
              title={item.settled ? "重新打开" : "标记完成"}
              onClick={() => {
                if (!disabled) onManage(item.settled ? "reopen" : "settle", item);
              }}
            >
              <Icon name={item.settled ? "undo-2" : "circle-check"} size="sm" />
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className={styles.quickButton}
                  aria-label={`管理${title}`}
                  title="更多操作"
                  disabled={disabled}
                >
                  <Icon name="more-horizontal" size="sm" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content>{actions(DropdownMenu)}</DropdownMenu.Content>
            </DropdownMenu.Root>
          </div>
          {source && onSource && (
            <button
              type="button"
              className={styles.sourceBadge}
              disabled={busy}
              onClick={() => onSource(source)}
            >
              {assistantName ?? "助理"}派发
            </button>
          )}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Content>{actions(ContextMenu)}</ContextMenu.Content>
    </ContextMenu.Root>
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
            <div className={styles.group} data-attention={group.id === "attention" || undefined}>
              <span>{group.title}</span>
              <small>{group.rows.length}</small>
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
          <button
            type="button"
            className={styles.settledToggle}
            aria-expanded={settledVisible}
            onClick={() => setExpanded((current) => !current)}
          >
            <span>{settledGroup.title}</span>
            <span className={styles.settledCount}>
              <span>{settledGroup.rows.length}</span>
              <Icon size="xs" name={settledVisible ? "chevron-down" : "chevron-right"} />
            </span>
          </button>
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
            <div className={styles.group} data-attention={group.id === "attention" || undefined}>
              <span>{group.title}</span>
              <small>{group.rows.length}</small>
            </div>
            {group.rows.map((item) => {
              const index = offset++;
              return (
                <button
                  className={styles.searchRow}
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
                  <SearchSummary item={item} />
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
