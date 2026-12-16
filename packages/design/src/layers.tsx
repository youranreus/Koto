import * as Alert from "@radix-ui/react-alert-dialog";
import * as Context from "@radix-ui/react-context-menu";
import * as Modal from "@radix-ui/react-dialog";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import * as Pop from "@radix-ui/react-popover";
import * as Tip from "@radix-ui/react-tooltip";
import { MotionConfig } from "motion/react";
import {
  type ComponentProps,
  createContext,
  type KeyboardEventHandler,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import styles from "./layers.module.css";

export type ThemeMode = "system" | "light" | "dark";

const ThemeContext = createContext<ThemeMode | undefined>(undefined);

export function DesignProvider({
  children,
  systemPanelOpen = false,
  theme,
}: {
  children?: ReactNode;
  systemPanelOpen?: boolean;
  theme?: ThemeMode | undefined;
}) {
  const inheritedTheme = useContext(ThemeContext);
  const ownsTheme = theme !== undefined || inheritedTheme === undefined;
  const resolvedTheme = theme ?? inheritedTheme ?? "system";

  useLayoutEffect(() => {
    if (!ownsTheme) return;
    const root = document.documentElement;
    const previous = root.getAttribute("data-theme");
    if (resolvedTheme === "light" || resolvedTheme === "dark") {
      root.dataset.theme = resolvedTheme;
      return () => {
        if (previous === null) root.removeAttribute("data-theme");
        else root.dataset.theme = previous;
      };
    }
    if (typeof window.matchMedia !== "function") return;
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      root.dataset.theme = preference.matches ? "dark" : "light";
    };
    sync();
    preference.addEventListener("change", sync);
    return () => {
      preference.removeEventListener("change", sync);
      if (previous === null) root.removeAttribute("data-theme");
      else root.dataset.theme = previous;
    };
  }, [ownsTheme, resolvedTheme]);
  useLayoutEffect(() => {
    if (!systemPanelOpen) return;
    const defer = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", defer, true);
    return () => window.removeEventListener("keydown", defer, true);
  }, [systemPanelOpen]);
  return (
    <ThemeContext.Provider value={resolvedTheme}>
      <MotionConfig reducedMotion="user" transition={{ duration: 0.14, ease: "easeOut" }}>
        <Tip.Provider delayDuration={300}>{children}</Tip.Provider>
      </MotionConfig>
    </ThemeContext.Provider>
  );
}

// Radix registers its document listener in a passive effect. During portal handoff the previous
// listener can still fire. Never let it dismiss a parent while a newer layer owns Escape.
export function useLayer(onEscape?: (event: KeyboardEvent) => void) {
  const id = useId();
  return {
    "data-koto-layer": id,
    onEscapeKeyDown(event: KeyboardEvent) {
      const layers = document.querySelectorAll("[data-koto-layer]");
      if (layers[layers.length - 1]?.getAttribute("data-koto-layer") !== id) {
        event.preventDefault();
        return;
      }
      onEscape?.(event);
    },
  };
}

export const Dialog = {
  Root: Modal.Root,
  Trigger: Modal.Trigger,
  Title: Modal.Title,
  Description: Modal.Description,
  Close: Modal.Close,
  Content({
    className = "",
    dismissOnOutside = true,
    onPointerDownOutside,
    ...props
  }: ComponentProps<typeof Modal.Content> & { dismissOnOutside?: boolean }) {
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Modal.Portal>
        <Modal.Overlay
          className={styles.overlay}
          onPointerDown={(e) => {
            if (!dismissOnOutside) e.preventDefault();
          }}
        />
        <Modal.Content
          {...props}
          {...layer}
          className={`${styles.modal} ${className}`}
          onPointerDownOutside={(event) => {
            if (!dismissOnOutside) event.preventDefault();
            onPointerDownOutside?.(event);
          }}
        />
      </Modal.Portal>
    );
  },
};
export const AlertDialog = {
  Root: Alert.Root,
  Trigger: Alert.Trigger,
  Title: Alert.Title,
  Description: Alert.Description,
  Cancel: Alert.Cancel,
  Action: Alert.Action,
  Content({ className = "", ...props }: ComponentProps<typeof Alert.Content>) {
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Alert.Portal>
        <Alert.Overlay className={styles.overlay} onPointerDown={(e) => e.preventDefault()} />
        <Alert.Content {...props} {...layer} className={`${styles.modal} ${className}`} />
      </Alert.Portal>
    );
  },
};
export const Popover = {
  Root(props: Omit<ComponentProps<typeof Pop.Root>, "modal">) {
    return <Pop.Root {...props} modal={false} />;
  },
  Trigger: Pop.Trigger,
  Close: Pop.Close,
  Anchor: Pop.Anchor,
  Content({ className = "", ...props }: ComponentProps<typeof Pop.Content>) {
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Pop.Portal>
        <Pop.Content
          sideOffset={6}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${styles.floating} ${className}`}
        />
      </Pop.Portal>
    );
  },
};
export const Tooltip = {
  Root: Tip.Root,
  Trigger: Tip.Trigger,
  Provider: Tip.Provider,
  Content({ className = "", ...props }: ComponentProps<typeof Tip.Content>) {
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Tip.Portal>
        <Tip.Content
          sideOffset={6}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${styles.tip} ${className}`}
        />
      </Tip.Portal>
    );
  },
};
// Radix defers roving focus to the next task. During that gap Enter must not activate the previous command.
function useMenuKeys(onCapture?: KeyboardEventHandler<HTMLDivElement>) {
  const pending = useRef<EventTarget | null>(null);
  const capture: KeyboardEventHandler<HTMLDivElement> = (event) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if ((event.key === "Enter" || event.key === " ") && pending.current === event.target) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onCapture?.(event);
    if (
      !event.defaultPrevented &&
      ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)
    ) {
      pending.current = event.target;
      const source = event.target;
      queueMicrotask(() =>
        setTimeout(() => {
          if (pending.current === source) pending.current = null;
        }, 0),
      );
    }
  };
  return capture;
}

export const DropdownMenu = {
  Root(props: Omit<ComponentProps<typeof Dropdown.Root>, "modal">) {
    return <Dropdown.Root {...props} modal={false} />;
  },
  Trigger: Dropdown.Trigger,
  Item: Dropdown.Item,
  Separator: Dropdown.Separator,
  Label: Dropdown.Label,
  Content({ className = "", onKeyDownCapture, ...props }: ComponentProps<typeof Dropdown.Content>) {
    const capture = useMenuKeys(onKeyDownCapture);
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Dropdown.Portal>
        <Dropdown.Content
          onKeyDownCapture={capture}
          align="end"
          sideOffset={6}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${styles.menu} ${className}`}
        />
      </Dropdown.Portal>
    );
  },
};
export const ContextMenu = {
  Root(props: Omit<ComponentProps<typeof Context.Root>, "modal">) {
    return <Context.Root {...props} modal={false} />;
  },
  Trigger: Context.Trigger,
  Item: Context.Item,
  Separator: Context.Separator,
  Label: Context.Label,
  Content({ className = "", onKeyDownCapture, ...props }: ComponentProps<typeof Context.Content>) {
    const capture = useMenuKeys(onKeyDownCapture);
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Context.Portal>
        <Context.Content
          onKeyDownCapture={capture}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${styles.menu} ${className}`}
        />
      </Context.Portal>
    );
  },
};
