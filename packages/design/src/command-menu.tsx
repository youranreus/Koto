import { useLayoutEffect, useRef, useState } from "react";
import styles from "./composer.module.css";
import { Icon } from "./widgets.tsx";

export type CommandChoice = {
  token: string;
  label: string;
  detail?: string;
  current?: boolean;
} & ({ execute: () => void } | { choices: readonly CommandChoice[] });

type Layer = { token: string; query: string; selected?: string | undefined };

export function CommandMenu({
  id,
  title,
  choices,
  back,
  choose,
  close,
}: {
  id: string;
  title: string;
  choices: readonly CommandChoice[];
  back: () => void;
  choose: (execute: () => void) => void;
  close: () => void;
}) {
  const [path, setPath] = useState<Layer[]>([{ token: "", query: "" }]);
  const input = useRef<HTMLInputElement>(null);
  const layer = path[path.length - 1]!;
  const branch = choices.find((c) => c.token === layer.token);
  const options = branch && "choices" in branch ? branch.choices : choices;
  const query = layer.query.trim().toLowerCase();
  const rows = options.filter((row) =>
    [row.label, row.detail, row.token].some((v) => v?.toLowerCase().includes(query)),
  );
  const active =
    rows.find((row) => row.token === layer.selected) ?? rows.find((row) => row.current) ?? rows[0];
  const label = branch?.label ?? title;
  function change(patch: Partial<Layer>) {
    setPath((previous) => [...previous.slice(0, -1), { ...layer, ...patch }]);
  }
  function pop() {
    if (path.length === 1) back();
    else setPath(path.slice(0, -1));
  }
  function select(row: CommandChoice) {
    if ("choices" in row) {
      setPath([
        ...path.slice(0, -1),
        { ...layer, selected: row.token },
        { token: row.token, query: "" },
      ]);
      input.current?.focus();
    } else choose(row.execute);
  }
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <div className={styles.commandSearch}>
        <button
          type="button"
          aria-label="返回"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={pop}
        >
          <Icon name="chevron-left" size="sm" />
        </button>
        <input
          ref={input}
          aria-label={`搜索${label}`}
          placeholder={`搜索${label}`}
          role="combobox"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={active ? id + rows.indexOf(active) : undefined}
          value={layer.query}
          onChange={(e) => change({ query: e.target.value, selected: undefined })}
          onBlur={close}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            const { key } = event;
            if (
              key === "Escape" ||
              (!layer.query && (key === "Backspace" || key === "ArrowLeft"))
            ) {
              event.preventDefault();
              if (!event.repeat) pop();
            } else if (key === "ArrowDown" || key === "ArrowUp") {
              event.preventDefault();
              if (active)
                change({
                  selected:
                    rows[
                      (rows.indexOf(active) + rows.length + (key === "ArrowDown" ? 1 : -1)) %
                        rows.length
                    ]?.token,
                });
            } else if (
              key === "Enter" ||
              key === "Tab" ||
              (key === "ArrowRight" && active && "choices" in active)
            ) {
              event.preventDefault();
              if (active && !event.repeat) select(active);
            }
          }}
        />
      </div>
      <div role="listbox" className={styles.commandChoices} id={id} aria-label={label}>
        {rows.map((row, i) => (
          <button
            key={row.token}
            type="button"
            role="option"
            id={id + i}
            aria-selected={active === row}
            tabIndex={-1}
            ref={(node) => {
              if (node && active === row) node.scrollIntoView({ block: "nearest" });
            }}
            onMouseMove={() => {
              if (active !== row) change({ selected: row.token });
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(row)}
          >
            <span className={styles.name}>{row.label}</span>
            <span className={styles.desc}>{row.detail}</span>
            {"choices" in row ? (
              <Icon name="chevron-right" size="sm" />
            ) : row.current ? (
              <Icon name="check" size="sm" />
            ) : null}
          </button>
        ))}
        {!rows.length && <span className={styles.empty}>没有匹配的选项</span>}
      </div>
    </>
  );
}
