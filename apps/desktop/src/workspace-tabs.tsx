import { Button, Icon, type IconName, Tabs } from "@koto/design";
import { type ReactNode, useState } from "react";
import type { WorkspaceLayout } from "./layout.ts";
import styles from "./shell.module.css";

export function Tool({
  name,
  label,
  disabled,
  onClick,
}: {
  name: IconName;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="quiet"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon name={name} size="sm" />
    </Button>
  );
}

export interface WorkspacePage {
  id: string;
  title: string;
  content: ReactNode;
}

export function WorkspaceTabs({
  layout,
  change,
  pages,
}: {
  layout: WorkspaceLayout;
  change: (next: WorkspaceLayout) => void;
  pages: readonly WorkspacePage[];
}) {
  const { pinned, selected } = layout;
  const [preview, setPreview] = useState<string | null>(null);
  const openPreview = preview && !pinned.includes(preview) ? preview : null;
  const active = openPreview ?? selected ?? pinned[0] ?? pages[0]?.id;
  if (!active) return null;
  const ids = pinned.includes(active) ? pinned : [...pinned, active];
  const index = pinned.indexOf(active);
  const pinnedActive = index !== -1;
  const maximized = layout.right.mode === "maximized";
  function select(id: string) {
    if (!pinned.includes(id)) {
      setPreview(id);
      return;
    }
    setPreview(null);
    if (id !== selected) change({ ...layout, selected: id });
  }
  function pin(id: string) {
    if (pinned.includes(id)) return;
    setPreview(null);
    change({ ...layout, pinned: [...pinned, id], selected: id });
  }
  function close(id: string, keepPreview = false) {
    setPreview(keepPreview ? id : null);
    const next = pinned.filter((item) => item !== id);
    const nextSelected =
      id === selected ? (next[Math.min(next.length - 1, pinned.indexOf(id))] ?? null) : selected;
    change({
      ...layout,
      pinned: next,
      selected: nextSelected,
      right: !next.length && !keepPreview ? { ...layout.right, mode: "collapsed" } : layout.right,
    });
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= pinned.length) return;
    const next = [...pinned];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    change({ ...layout, pinned: next });
  }
  return (
    <Tabs.Root className={styles.pages} value={active} onValueChange={select}>
      <div className={styles.tabs}>
        <Tabs.List aria-label="工作台页签" className={styles.scroller}>
          {ids.map((id) => (
            <Tabs.Trigger
              key={id}
              value={id}
              onDoubleClick={() => pin(id)}
              onAuxClick={(e) => {
                if (e.button === 1) close(id);
              }}
              onKeyDown={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  !e.altKey ||
                  !["ArrowLeft", "ArrowRight"].includes(e.key)
                )
                  return;
                e.preventDefault();
                e.stopPropagation();
                const from = pinned.indexOf(id);
                move(from, from + (e.key === "ArrowLeft" ? -1 : 1));
              }}
            >
              {pinned.includes(id) && <Icon name="pin" size="xs" />}
              {pages.find((page) => page.id === id)?.title ?? "暂不可用"}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tool
          name="pin"
          label={pinnedActive ? "取消固定" : "固定页签"}
          onClick={() => (pinnedActive ? close(active, true) : pin(active))}
        />
        <Tool
          name={maximized ? "minimize" : "maximize"}
          label={maximized ? "还原工作台" : "最大化工作台"}
          onClick={() =>
            change({
              ...layout,
              right: { ...layout.right, mode: maximized ? "split" : "maximized" },
            })
          }
        />
        <Tool name="x" label="关闭页签" onClick={() => close(active)} />
      </div>
      <div className={styles.tools}>
        {pages
          .filter((page) => !pinned.includes(page.id))
          .map((page) => (
            <Button
              key={page.id}
              size="sm"
              variant="quiet"
              aria-label={`打开${page.title}信息`}
              onClick={(event) =>
                event.metaKey && !pinned.includes(page.id) ? pin(page.id) : select(page.id)
              }
            >
              {page.title}
            </Button>
          ))}
        {pinnedActive && pinned.length > 1 && (
          <>
            <Button
              size="sm"
              variant="quiet"
              disabled={index === 0}
              aria-label="向左移动"
              onClick={() => move(index, index - 1)}
            >
              左移
            </Button>
            <Button
              size="sm"
              variant="quiet"
              disabled={index === pinned.length - 1}
              aria-label="向右移动"
              onClick={() => move(index, index + 1)}
            >
              右移
            </Button>
          </>
        )}
      </div>
      {ids.map((id) => (
        <Tabs.Content className={styles.content} value={id} key={id}>
          {pages.find((page) => page.id === id)?.content ?? (
            <p role="status">此页暂时无法打开，请检查会话和工作目录。</p>
          )}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}
