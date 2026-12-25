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
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useLayer } from "./layer-stack.ts";
import styles from "./layers.module.css";
import "./tokens-runtime.css";
import { Icon } from "./widgets.tsx";

export { isTopLayer, useLayer } from "./layer-stack.ts";

export type ThemeMode = "system" | "light" | "dark";
export type ReducedMotionPreference = "user" | "always" | "never";
export type ScrollbarMode = "system" | "overlay" | "always";

export function detectSystemScrollbarMode(): "overlay" | "always" {
  if (typeof document === "undefined" || !document.body) return "overlay";
  const probe = document.createElement("div");
  probe.dataset.nativeScrollbar = "";
  probe.style.position = "fixed";
  probe.style.top = "-9999px";
  probe.style.left = "-9999px";
  probe.style.width = "100px";
  probe.style.height = "100px";
  probe.style.overflow = "scroll";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  document.body.appendChild(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return width > 0 ? "always" : "overlay";
}

export interface TypographyPreferences {
  uiSize?: number | undefined;
  messageSize?: number | undefined;
  lineHeightMode?: "auto" | "unified" | undefined;
  unifiedLineHeight?: number | undefined;
  codeSize?: number | undefined;
}

function scalePx(base: number, size: number, reference = 15): number {
  return Math.round((base * size) / reference);
}

export function resolveTypographyVars(prefs: TypographyPreferences): Record<string, string> {
  const uiSize = prefs.uiSize ?? 13;
  const uiLineHeight = scalePx(18, uiSize, 13);
  const msgSize = prefs.messageSize ?? 15;
  const codeSize = prefs.codeSize ?? 12;
  const codeLineHeight = scalePx(20, codeSize, 12);

  const unifiedLineHeight =
    prefs.lineHeightMode === "unified" && typeof prefs.unifiedLineHeight === "number"
      ? Math.round(prefs.unifiedLineHeight)
      : undefined;
  const assistantLineHeight = unifiedLineHeight ?? scalePx(22, msgSize, 15);
  const codingLineHeight = unifiedLineHeight ?? scalePx(24, msgSize, 15);

  // Proportional heading scale matching Appendix B measurements (15/16/18/22px)
  const h1Size = scalePx(22, msgSize, 15);
  const h1Line = scalePx(28, msgSize, 15);
  const h2Size = scalePx(19, msgSize, 15);
  const h2Line = scalePx(26, msgSize, 15);
  const h3Size = scalePx(17, msgSize, 15);
  const h3Line = scalePx(24, msgSize, 15);
  const h4Size = msgSize;
  const h4Line = codingLineHeight;
  const h5Size = scalePx(13, msgSize, 15);
  const h5Line = scalePx(18, msgSize, 15);

  return {
    "--koto-ui-font-size": `${uiSize}px`,
    "--koto-ui-line-height": `${uiLineHeight}px`,
    "--koto-msg-font-size": `${msgSize}px`,
    "--koto-assistant-line-height": `${assistantLineHeight}px`,
    "--koto-coding-line-height": `${codingLineHeight}px`,
    "--koto-code-font-size": `${codeSize}px`,
    "--koto-code-line-height": `${codeLineHeight}px`,
    "--koto-heading1-font-size": `${h1Size}px`,
    "--koto-heading1-line-height": `${h1Line}px`,
    "--koto-heading2-font-size": `${h2Size}px`,
    "--koto-heading2-line-height": `${h2Line}px`,
    "--koto-heading3-font-size": `${h3Size}px`,
    "--koto-heading3-line-height": `${h3Line}px`,
    "--koto-heading4-font-size": `${h4Size}px`,
    "--koto-heading4-line-height": `${h4Line}px`,
    "--koto-heading5-font-size": `${h5Size}px`,
    "--koto-heading5-line-height": `${h5Line}px`,
  };
}

const ThemeContext = createContext<ThemeMode | undefined>(undefined);
const ScrollbarContext = createContext<ScrollbarMode | undefined>(undefined);

export function DesignProvider({
  children,
  systemPanelOpen = false,
  theme,
  reducedMotion,
  scrollbarMode,
  typography,
}: {
  children?: ReactNode;
  systemPanelOpen?: boolean;
  theme?: ThemeMode | undefined;
  reducedMotion?: ReducedMotionPreference | undefined;
  scrollbarMode?: ScrollbarMode | undefined;
  typography?: TypographyPreferences | undefined;
}) {
  const inheritedTheme = useContext(ThemeContext);
  const inheritedScrollbar = useContext(ScrollbarContext);
  const ownsTheme = theme !== undefined || inheritedTheme === undefined;
  const resolvedTheme = theme ?? inheritedTheme ?? "system";
  const ownsScrollbar = scrollbarMode !== undefined || inheritedScrollbar === undefined;
  const resolvedScrollbarPref = scrollbarMode ?? inheritedScrollbar ?? "system";
  const resolvedMotion = reducedMotion ?? "user";

  useLayoutEffect(() => {
    if (!ownsTheme) return;
    const root = document.documentElement;
    const previous = root.getAttribute("data-theme");
    const previousMode = root.getAttribute("data-theme-mode");
    root.dataset.themeMode = resolvedTheme;
    const restore = () => {
      if (previous === null) root.removeAttribute("data-theme");
      else root.dataset.theme = previous;
      if (previousMode === null) root.removeAttribute("data-theme-mode");
      else root.dataset.themeMode = previousMode;
    };
    if (resolvedTheme === "light" || resolvedTheme === "dark") {
      root.dataset.theme = resolvedTheme;
      return restore;
    }
    if (typeof window.matchMedia !== "function") return restore;
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      root.dataset.theme = preference.matches ? "dark" : "light";
    };
    sync();
    preference.addEventListener("change", sync);
    return () => {
      preference.removeEventListener("change", sync);
      restore();
    };
  }, [ownsTheme, resolvedTheme]);

  useLayoutEffect(() => {
    if (reducedMotion === undefined) return;
    const root = document.documentElement;
    const previous = root.getAttribute("data-reduced-motion");
    if (reducedMotion === "always") {
      root.dataset.reducedMotion = "reduce";
    } else if (reducedMotion === "never") {
      root.dataset.reducedMotion = "no-preference";
    } else {
      root.removeAttribute("data-reduced-motion");
    }
    return () => {
      if (previous === null) root.removeAttribute("data-reduced-motion");
      else root.dataset.reducedMotion = previous;
    };
  }, [reducedMotion]);

  useLayoutEffect(() => {
    if (!ownsScrollbar) return;
    const root = document.documentElement;
    // Scroll events do not bubble. Capture also covers menus rendered in portals.
    const scrolling = new Map<HTMLElement, number>();
    const showThumb = ({ target }: Event) => {
      if (!(target instanceof HTMLElement) || root.dataset.scrollbar !== "overlay") return;
      if (target.hasAttribute("data-native-scrollbar")) return;
      if (!scrolling.has(target)) target.dataset.scrolling = "true";
      window.clearTimeout(scrolling.get(target));
      scrolling.set(
        target,
        window.setTimeout(() => {
          delete target.dataset.scrolling;
          scrolling.delete(target);
        }, 800),
      );
    };
    document.addEventListener("scroll", showThumb, { capture: true, passive: true });
    const previous = root.getAttribute("data-scrollbar");
    const previousPref = root.getAttribute("data-scrollbar-preference");
    const sync = () => {
      root.dataset.scrollbarPreference = resolvedScrollbarPref;
      root.dataset.scrollbar =
        resolvedScrollbarPref === "system" ? detectSystemScrollbarMode() : resolvedScrollbarPref;
    };
    sync();
    if (resolvedScrollbarPref === "system") {
      window.addEventListener("resize", sync);
    }
    return () => {
      if (resolvedScrollbarPref === "system") {
        window.removeEventListener("resize", sync);
      }
      document.removeEventListener("scroll", showThumb, true);
      for (const [element, timer] of scrolling) {
        window.clearTimeout(timer);
        delete element.dataset.scrolling;
      }
      if (previous === null) root.removeAttribute("data-scrollbar");
      else root.dataset.scrollbar = previous;
      if (previousPref === null) root.removeAttribute("data-scrollbar-preference");
      else root.dataset.scrollbarPreference = previousPref;
    };
  }, [ownsScrollbar, resolvedScrollbarPref]);

  const typographyUiSize = typography?.uiSize;
  const typographyMsgSize = typography?.messageSize;
  const typographyLineMode = typography?.lineHeightMode;
  const typographyUnifiedLh = typography?.unifiedLineHeight;
  const typographyCodeSize = typography?.codeSize;
  const hasTypography = typography !== undefined;

  useLayoutEffect(() => {
    if (!hasTypography) return;
    const root = document.documentElement;
    const vars = resolveTypographyVars({
      uiSize: typographyUiSize,
      messageSize: typographyMsgSize,
      lineHeightMode: typographyLineMode,
      unifiedLineHeight: typographyUnifiedLh,
      codeSize: typographyCodeSize,
    });
    const previous = new Map<string, string>();
    for (const [key, value] of Object.entries(vars)) {
      previous.set(key, root.style.getPropertyValue(key));
      root.style.setProperty(key, value);
    }
    return () => {
      for (const [key, value] of previous.entries()) {
        if (value) root.style.setProperty(key, value);
        else root.style.removeProperty(key);
      }
    };
  }, [
    hasTypography,
    typographyUiSize,
    typographyMsgSize,
    typographyLineMode,
    typographyUnifiedLh,
    typographyCodeSize,
  ]);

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
      <ScrollbarContext.Provider value={resolvedScrollbarPref}>
        <MotionConfig
          reducedMotion={resolvedMotion}
          transition={{ duration: 0.15, ease: "easeOut" }}
        >
          <Tip.Provider delayDuration={400} skipDelayDuration={350}>
            {children}
          </Tip.Provider>
        </MotionConfig>
      </ScrollbarContext.Provider>
    </ThemeContext.Provider>
  );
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
            if (
              !dismissOnOutside ||
              (event.target instanceof Element && event.target.closest("[data-toast-count]"))
            )
              event.preventDefault();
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

interface SubMenuContextValue {
  closeSub: () => void;
  isOpenRef: RefObject<boolean>;
  triggerRef: RefObject<HTMLDivElement | null>;
}

const SubMenuContext = createContext<SubMenuContextValue | null>(null);

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
  } else {
    (ref as { current: T | null }).current = value;
  }
}

function useSubMenuEscape(onEscapeKeyDown?: (event: KeyboardEvent) => void) {
  const subCtx = useContext(SubMenuContext);
  return useLayer((event) => {
    onEscapeKeyDown?.(event);
    if (event.defaultPrevented || !subCtx || !subCtx.isOpenRef.current) return;
    event.preventDefault();
    subCtx.isOpenRef.current = false;
    subCtx.closeSub();
    const trigger = subCtx.triggerRef.current;
    if (trigger) {
      trigger.focus({ preventScroll: true });
      queueMicrotask(() => {
        if (document.activeElement !== trigger) {
          trigger.focus({ preventScroll: true });
        }
      });
    }
  });
}

function DropdownSub({
  open,
  defaultOpen = false,
  onOpenChange,
  children,
}: ComponentProps<typeof Dropdown.Sub>) {
  const isControlled = open !== undefined;
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const currentOpen = isControlled ? open : innerOpen;
  const isOpenRef = useRef(currentOpen);
  isOpenRef.current = currentOpen;
  const triggerRef = useRef<HTMLDivElement | null>(null);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      isOpenRef.current = next;
      if (!isControlled) setInnerOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );
  const closeSub = useCallback(() => handleOpenChange(false), [handleOpenChange]);

  return (
    <SubMenuContext.Provider value={{ closeSub, isOpenRef, triggerRef }}>
      <Dropdown.Sub open={currentOpen} onOpenChange={handleOpenChange}>
        {children}
      </Dropdown.Sub>
    </SubMenuContext.Provider>
  );
}

function ContextSub({
  open,
  defaultOpen = false,
  onOpenChange,
  children,
}: ComponentProps<typeof Context.Sub>) {
  const isControlled = open !== undefined;
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const currentOpen = isControlled ? open : innerOpen;
  const isOpenRef = useRef(currentOpen);
  isOpenRef.current = currentOpen;
  const triggerRef = useRef<HTMLDivElement | null>(null);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      isOpenRef.current = next;
      if (!isControlled) setInnerOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );
  const closeSub = useCallback(() => handleOpenChange(false), [handleOpenChange]);

  return (
    <SubMenuContext.Provider value={{ closeSub, isOpenRef, triggerRef }}>
      <Context.Sub open={currentOpen} onOpenChange={handleOpenChange}>
        {children}
      </Context.Sub>
    </SubMenuContext.Provider>
  );
}

export const DropdownMenu = {
  Root(props: Omit<ComponentProps<typeof Dropdown.Root>, "modal">) {
    return <Dropdown.Root {...props} modal={false} />;
  },
  Trigger: Dropdown.Trigger,
  Item: Dropdown.Item,
  CheckboxItem: Dropdown.CheckboxItem,
  RadioGroup: Dropdown.RadioGroup,
  RadioItem: Dropdown.RadioItem,
  Separator: Dropdown.Separator,
  Label: Dropdown.Label,
  Sub: DropdownSub,
  SubTrigger({
    className = "",
    children,
    ref,
    ...props
  }: ComponentProps<typeof Dropdown.SubTrigger>) {
    const subCtx = useContext(SubMenuContext);
    const mergedRef = useCallback(
      (node: HTMLDivElement | null) => {
        if (subCtx) subCtx.triggerRef.current = node;
        assignRef(ref, node);
      },
      [ref, subCtx],
    );
    return (
      <Dropdown.SubTrigger
        {...props}
        ref={mergedRef}
        className={`${styles.subTrigger} ${className}`}
      >
        <span className={styles.subTriggerLabel}>{children}</span>
        <span className={styles.subTriggerChevron} aria-hidden="true">
          <Icon name="chevron-right" size="xs" />
        </span>
      </Dropdown.SubTrigger>
    );
  },
  SubContent({
    className = "",
    onKeyDownCapture,
    ...props
  }: ComponentProps<typeof Dropdown.SubContent>) {
    const capture = useMenuKeys(onKeyDownCapture);
    const layer = useSubMenuEscape(props.onEscapeKeyDown);
    return (
      <Dropdown.Portal>
        <Dropdown.SubContent
          onKeyDownCapture={capture}
          sideOffset={4}
          alignOffset={-4}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${styles.menu} ${className}`}
        />
      </Dropdown.Portal>
    );
  },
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
  CheckboxItem: Context.CheckboxItem,
  RadioGroup: Context.RadioGroup,
  RadioItem: Context.RadioItem,
  Separator: Context.Separator,
  Label: Context.Label,
  Sub: ContextSub,
  SubTrigger({
    className = "",
    children,
    ref,
    ...props
  }: ComponentProps<typeof Context.SubTrigger>) {
    const subCtx = useContext(SubMenuContext);
    const mergedRef = useCallback(
      (node: HTMLDivElement | null) => {
        if (subCtx) subCtx.triggerRef.current = node;
        assignRef(ref, node);
      },
      [ref, subCtx],
    );
    return (
      <Context.SubTrigger
        {...props}
        ref={mergedRef}
        className={`${styles.subTrigger} ${className}`}
      >
        <span className={styles.subTriggerLabel}>{children}</span>
        <span className={styles.subTriggerChevron} aria-hidden="true">
          <Icon name="chevron-right" size="xs" />
        </span>
      </Context.SubTrigger>
    );
  },
  SubContent({
    className = "",
    onKeyDownCapture,
    ...props
  }: ComponentProps<typeof Context.SubContent>) {
    const capture = useMenuKeys(onKeyDownCapture);
    const layer = useSubMenuEscape(props.onEscapeKeyDown);
    return (
      <Context.Portal>
        <Context.SubContent
          onKeyDownCapture={capture}
          sideOffset={4}
          alignOffset={-4}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${styles.menu} ${className}`}
        />
      </Context.Portal>
    );
  },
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
