import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import styles from "./cascade-menu.module.css";
import { Icon, type IconName } from "./widgets.tsx";

export interface CascadeMenuItem {
  id: string;
  label: string;
  icon?: IconName | undefined;
  leading?: ReactNode | undefined;
  detail?: string | undefined;
  mark?: { kind: "radio" | "checkbox"; checked: boolean } | undefined;
  disabled?: boolean | undefined;
  children?: readonly CascadeMenuItem[] | undefined;
  dismissOnSelect?: boolean | undefined;
  onSelect?: (() => void) | undefined;
}

interface CascadeMenuProps {
  label: string;
  trigger: ReactNode;
  triggerClassName?: string | undefined;
  disabled?: boolean | undefined;
  align?: "start" | "end" | undefined;
  side?: "top" | "bottom" | undefined;
  items: readonly CascadeMenuItem[];
  onOpenChange?: ((open: boolean) => void) | undefined;
}

function treeDepth(items: readonly CascadeMenuItem[]): number {
  let depth = 1;
  for (const item of items) {
    if (item.children) depth = Math.max(depth, 1 + treeDepth(item.children));
  }
  return depth;
}

export function CascadeMenu({
  label,
  trigger,
  triggerClassName = "",
  disabled = false,
  align = "start",
  side = "bottom",
  items,
  onOpenChange,
}: CascadeMenuProps) {
  const layerBaseId = useId();
  const [open, setOpenState] = useState(false);
  const [path, setPath] = useState<number[]>([]);
  const [expandedDepth, setExpandedDepth] = useState(0);
  const [rects, setRects] = useState<Array<{ left: number; top: number }>>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRefs = useRef<Array<HTMLDivElement | null>>([]);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const directionRef = useRef<1 | -1>(1);

  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  const columns = useMemo(() => {
    const result: Array<{ key: string; items: readonly CascadeMenuItem[] }> = [
      { key: "root", items },
    ];
    for (let depth = 0; depth < expandedDepth && depth < path.length; depth++) {
      const idx = path[depth];
      const row = idx !== undefined ? result[depth]?.items[idx] : undefined;
      if (row?.children)
        result.push({ key: `${result[depth]?.key}/${row.id}`, items: row.children });
      else break;
    }
    return result;
  }, [items, path, expandedDepth]);

  const close = useCallback(
    (restoreFocus = false) => {
      clearTimeout(hoverTimer.current);
      setOpen(false);
      setPath([]);
      setExpandedDepth(0);
      setRects([]);
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
    },
    [setOpen],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        (triggerRef.current?.contains(target) ||
          panelRefs.current.some((panel) => panel?.contains(target)))
      )
        return;
      close(false);
    };
    const onResize = () => close(false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        const layers = document.querySelectorAll("[data-koto-layer]");
        const topLayer = layers[layers.length - 1]?.getAttribute("data-koto-layer") ?? "";
        if (topLayer && !topLayer.startsWith(`${layerBaseId}:`)) return;
        event.preventDefault();
        event.stopPropagation();
        if (columns.length > 1) {
          const nextDepth = columns.length - 2;
          setExpandedDepth(nextDepth);
          setPath((prev) => prev.slice(0, nextDepth + 1));
        } else {
          close(true);
        }
      } else if (event.key === "ArrowLeft" && columns.length > 1) {
        event.preventDefault();
        const nextDepth = columns.length - 2;
        setExpandedDepth(nextDepth);
        setPath((prev) => prev.slice(0, nextDepth + 1));
      } else if (event.key === "ArrowRight") {
        const depth = Math.max(0, path.length - 1);
        const cur = path[depth];
        const row = cur !== undefined ? columns[depth]?.items[cur] : undefined;
        if (row?.children) {
          event.preventDefault();
          const first = row.children.findIndex((c) => !c.disabled);
          setExpandedDepth(depth + 1);
          setPath((prev) => [...prev.slice(0, depth + 1), Math.max(first, 0)]);
        }
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const depth = Math.max(0, path.length - 1);
        const col = columns[depth]?.items ?? [];
        const enabled = col.map((c, i) => (!c.disabled ? i : -1)).filter((i) => i >= 0);
        if (!enabled.length) return;
        const cur = path[depth];
        const pos = cur !== undefined ? enabled.indexOf(cur) : -1;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const next = enabled[(pos + delta + enabled.length) % enabled.length] ?? enabled[0];
        if (next !== undefined) {
          setExpandedDepth(depth);
          setPath((prev) => [...prev.slice(0, depth), next]);
        }
      } else if (event.key === "Enter") {
        const depth = Math.max(0, path.length - 1);
        const cur = path[depth];
        const row = cur !== undefined ? columns[depth]?.items[cur] : undefined;
        if (!row || row.disabled) return;
        event.preventDefault();
        if (row.onSelect) {
          row.onSelect();
          if (row.dismissOnSelect !== false) close(true);
        } else if (row.children) {
          const first = row.children.findIndex((c) => !c.disabled);
          setExpandedDepth(depth + 1);
          setPath((prev) => [...prev.slice(0, depth + 1), Math.max(first, 0)]);
        }
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, path, columns, close, layerBaseId]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const anchor = triggerRef.current.getBoundingClientRect();
    const nextRects: Array<{ left: number; top: number }> = [];
    const levels = treeDepth(items);
    const needed = (levels - 1) * 196;

    for (let depth = 0; depth < columns.length; depth++) {
      const panel = panelRefs.current[depth];
      const w = panel?.offsetWidth || 200;
      const h = panel?.offsetHeight || 160;
      let left: number;
      let top: number;
      if (depth === 0) {
        const rawLeft = align === "end" ? anchor.right - w : anchor.left;
        left = Math.max(8, Math.min(window.innerWidth - w - 8, rawLeft));
        const rightAvail = window.innerWidth - (left + w);
        const leftAvail = left;
        directionRef.current =
          rightAvail >= needed ? 1 : leftAvail >= needed ? -1 : rightAvail >= leftAvail ? 1 : -1;
        top = side === "top" ? anchor.top - h - 6 : anchor.bottom + 6;
        if (side === "top" && top < 8) top = anchor.bottom + 6;
        if (side === "bottom" && top + h > window.innerHeight - 8) top = anchor.top - h - 6;
      } else {
        const parentPanel = panelRefs.current[depth - 1];
        const parentPos = nextRects[depth - 1] ?? { left: anchor.left, top: anchor.top };
        const parentW = parentPanel?.offsetWidth || 200;
        const parentIdx = path[depth - 1] ?? 0;
        const parentRow = parentPanel?.querySelectorAll("button")[parentIdx];
        const rowTop = parentPos.top + (parentRow ? parentRow.offsetTop : 6);
        left = directionRef.current > 0 ? parentPos.left + parentW + 4 : parentPos.left - w - 4;
        top = rowTop - 6;
      }
      nextRects.push({
        left: Math.max(8, Math.min(left, window.innerWidth - w - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - h - 8)),
      });
    }
    setRects(nextRects);
  }, [open, columns.length, path, align, side, items]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-menu-open={open ? "true" : undefined}
        className={`${styles.trigger} ${triggerClassName}`}
        onClick={() => {
          if (open) {
            close(true);
          } else {
            const first = items.findIndex((i) => !i.disabled);
            setPath(first >= 0 ? [first] : []);
            setExpandedDepth(first >= 0 && items[first]?.children ? 1 : 0);
            setOpen(true);
          }
        }}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          columns.map((col, depth) => {
            const pos = rects[depth];
            const activeIdx = path[depth];
            return (
              <div
                key={col.key}
                ref={(node) => {
                  panelRefs.current[depth] = node;
                }}
                role="menu"
                data-koto-layer={`${layerBaseId}:${depth}`}
                data-side={depth === 0 ? side : directionRef.current > 0 ? "right" : "left"}
                aria-label={
                  depth === 0
                    ? label
                    : (columns[depth - 1]?.items[path[depth - 1] ?? 0]?.label ?? label)
                }
                className={styles.panel}
                style={
                  pos
                    ? { left: pos.left, top: pos.top }
                    : { left: -9999, top: -9999, visibility: "hidden" }
                }
                onPointerEnter={() => clearTimeout(hoverTimer.current)}
              >
                {col.items.length === 0 ? (
                  <p className={styles.empty}>暂无选项</p>
                ) : (
                  col.items.map((item, idx) => {
                    const isExpanded =
                      activeIdx === idx && Boolean(item.children) && columns.length > depth + 1;
                    const activate = () => {
                      if (item.disabled) return;
                      setPath((prev) => [...prev.slice(0, depth), idx]);
                      setExpandedDepth(item.children ? depth + 1 : depth);
                    };
                    const commonProps = {
                      type: "button" as const,
                      "aria-haspopup": item.children ? ("menu" as const) : undefined,
                      "aria-expanded": item.children ? isExpanded : undefined,
                      disabled: item.disabled,
                      "data-active": activeIdx === idx,
                      className: styles.row,
                      title: item.label,
                      onPointerEnter: () => {
                        clearTimeout(hoverTimer.current);
                        if (item.disabled) return;
                        if (columns.length > depth + 1 && activeIdx !== idx) {
                          hoverTimer.current = setTimeout(activate, 250);
                        } else {
                          activate();
                        }
                      },
                      onClick: (event: React.MouseEvent) => {
                        event.stopPropagation();
                        if (item.disabled) return;
                        if (item.onSelect) {
                          item.onSelect();
                          if (item.dismissOnSelect !== false) close(true);
                        } else if (item.children) {
                          activate();
                        }
                      },
                    };
                    const content = (
                      <>
                        {item.leading}
                        {item.icon && <Icon name={item.icon} size="sm" />}
                        <span className={styles.label}>{item.label}</span>
                        {item.detail && <span className={styles.detail}>{item.detail}</span>}
                        {item.mark?.kind === "radio" && item.mark.checked && (
                          <Icon name="check" size="sm" />
                        )}
                        {item.mark?.kind === "checkbox" && (
                          <span className={styles.checkbox}>
                            {item.mark.checked && <Icon name="check" size="xs" />}
                          </span>
                        )}
                        {item.children && <Icon name="chevron-right" size="xs" />}
                      </>
                    );
                    if (item.mark?.kind === "radio") {
                      return (
                        <button
                          key={item.id}
                          {...commonProps}
                          role="menuitemradio"
                          aria-checked={item.mark.checked}
                        >
                          {content}
                        </button>
                      );
                    }
                    if (item.mark?.kind === "checkbox") {
                      return (
                        <button
                          key={item.id}
                          {...commonProps}
                          role="menuitemcheckbox"
                          aria-checked={item.mark.checked}
                        >
                          {content}
                        </button>
                      );
                    }
                    return (
                      <button key={item.id} {...commonProps} role="menuitem">
                        {content}
                      </button>
                    );
                  })
                )}
              </div>
            );
          }),
          document.body,
        )}
    </>
  );
}
