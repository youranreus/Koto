import { Button, Dialog, Icon, Select } from "@koto/design";
import { type ReactNode, useLayoutEffect, useRef } from "react";

export function Modal({
  title,
  close,
  children,
  wide = false,
  search = false,
  blocked = false,
  restoreFocus,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  search?: boolean;
  blocked?: boolean;
  restoreFocus?: () => boolean;
}) {
  const previous = useRef(document.activeElement);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    function dismissTopDialog(event: KeyboardEvent) {
      if (
        blocked ||
        event.key !== "Escape" ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented
      )
        return;
      if (event.target instanceof HTMLElement && event.target.dataset.escapeClears === "true") {
        return;
      }
      const layers = document.querySelectorAll('[data-koto-layer]:not([data-state="closed"])');
      if (layers[layers.length - 1] !== panel.current) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    window.addEventListener("keydown", dismissTopDialog, true);
    return () => window.removeEventListener("keydown", dismissTopDialog, true);
  }, [blocked, close]);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !blocked) close();
      }}
    >
      <Dialog.Content
        ref={panel}
        className={search ? "sheet searchPanel" : wide ? "sheet wide" : "sheet"}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (
            blocked ||
            event.isComposing ||
            event.keyCode === 229 ||
            (event.target instanceof HTMLElement && event.target.dataset.escapeClears === "true")
          ) {
            event.preventDefault();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (restoreFocus?.()) return;
          const trigger = previous.current;
          if (
            trigger instanceof HTMLElement &&
            trigger.isConnected &&
            (!document.querySelector("[role=dialog]") || trigger.closest("[role=dialog]"))
          )
            trigger.focus({ preventScroll: true });
        }}
      >
        {search ? (
          <Dialog.Title className="searchTitle">{title}</Dialog.Title>
        ) : (
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button shape="circle" size="sm" aria-label="关闭">
                <Icon name="x" />
              </Button>
            </Dialog.Close>
          </header>
        )}
        {children}
      </Dialog.Content>
    </Dialog.Root>
  );
}
export function Choice<T extends string>({
  label,
  items,
  value,
  change,
  description,
  settingId,
}: {
  label: string;
  items: readonly T[];
  value: T;
  change: (next: T) => void;
  description?: string;
  settingId?: string | undefined;
}) {
  return (
    <div className="field" data-setting-id={settingId}>
      {description ? (
        <span className="dailySettingsRowText">
          <strong>{label}</strong>
          <small>{description}</small>
        </span>
      ) : (
        <span>{label}</span>
      )}
      <Select.Root
        value={value}
        onValueChange={(v) => {
          const item = items.find((item) => item === v);
          if (item !== undefined) change(item);
        }}
      >
        <Select.Trigger aria-label={label}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content align="end" className="settingsSelectMenu">
          {items.map((item) => (
            <Select.Item key={item} value={item}>
              {item}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </div>
  );
}
