import * as Options from "@radix-ui/react-select";
import * as Toggle from "@radix-ui/react-switch";
import * as Group from "@radix-ui/react-tabs";
import * as Bar from "@radix-ui/react-toolbar";
import { animate, bindTrigger } from "kubai-icons/runtime";
import { type ComponentProps, useCallback, useId, useMemo } from "react";
import effects from "../../design-tokens/generated/kubai-line-motion.json" with { type: "json" };
import artwork from "../../design-tokens/generated/kubai-line-svgs.json" with { type: "json" };
import { useLayer } from "./layer-stack.ts";
import layers from "./layers.module.css";
import styles from "./widgets.module.css";

export type IconName = keyof typeof artwork.icons;
export const ICON_NAMES: readonly IconName[] = Object.keys(artwork.icons) as IconName[];
export function Icon({
  name,
  size = "base",
  variant = "outline",
  motion,
  label,
}: {
  name: IconName;
  motion?: "parent" | undefined;
  variant?: "outline" | "fill";
  size?: "xs" | "sm" | "base" | "lg" | "xl" | "hero";
  label?: string;
}) {
  const prefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const dimension = `var(--koto-icon-size-${size})`;
  // Keep the animated layers mounted when the parent refreshes its label.
  const markup = useMemo(
    () => ({ __html: artwork.icons[name].replaceAll("__K__", prefix) }),
    [name, prefix],
  );
  const attach = useCallback(
    (svg: SVGSVGElement | null) => {
      if (!svg?.parentElement) return;
      const icon = {
        name,
        style: "line" as const,
        markup: artwork.icons[name],
        line: { w: {}, fx: effects[name] },
        tap: false,
      };
      const controller = animate(svg, icon, { variant });
      const unbind = bindTrigger(
        svg.parentElement,
        {
          ...controller,
          hover(active) {
            if (!active || svg.ownerDocument.documentElement.dataset.reducedMotion !== "reduce")
              controller.hover(active);
          },
        },
        icon,
      );
      return () => {
        unbind();
        controller.destroy();
      };
    },
    [name, variant],
  );
  return (
    <svg
      ref={motion === "parent" ? attach : undefined}
      width={dimension}
      height={dimension}
      viewBox="0 0 24 24"
      fill="none"
      className={styles.icon}
      data-variant={variant}
      aria-hidden={!label}
      aria-label={label}
      role={label ? "img" : undefined}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: Only generated Kubai fragments from the checked-in manifest are allowed.
      dangerouslySetInnerHTML={markup}
    />
  );
}

export function Keycap({ className = "", ...props }: ComponentProps<"kbd">) {
  return <kbd {...props} className={`${styles.keycap} ${className}`} />;
}

export const Toolbar = {
  Root({ className = "", ...props }: ComponentProps<typeof Bar.Root>) {
    return <Bar.Root {...props} className={`${styles.toolbar} ${className}`} />;
  },
  Button: Bar.Button,
  Separator: Bar.Separator,
};

export const Tabs = {
  Root: Group.Root,
  List({ className = "", ...props }: ComponentProps<typeof Group.List>) {
    return <Group.List {...props} className={`${styles.tabList} ${className}`} />;
  },
  Trigger({ className = "", ...props }: ComponentProps<typeof Group.Trigger>) {
    return <Group.Trigger {...props} className={`${styles.tab} ${className}`} />;
  },
  Content: Group.Content,
};

export function Switch({
  className = "",
  ...props
}: Omit<ComponentProps<typeof Toggle.Root>, "asChild" | "children">) {
  return (
    <Toggle.Root {...props} className={`${styles.switchTrack} ${className}`}>
      <Toggle.Thumb className={styles.thumb} />
    </Toggle.Root>
  );
}

export function PickerTrigger({ className = "", children, ...props }: ComponentProps<"button">) {
  return (
    <button type="button" {...props} className={`${styles.select} ${className}`}>
      {children}
      <Icon name="chevron-down" size="xs" />
    </button>
  );
}

export const Select = {
  Root: Options.Root,
  Value: Options.Value,
  Icon({ children, ...props }: ComponentProps<typeof Options.Icon>) {
    if (children) return <Options.Icon {...props}>{children}</Options.Icon>;
    return (
      <Options.Icon asChild {...props}>
        <Icon name="chevron-down" size="xs" />
      </Options.Icon>
    );
  },
  Trigger({
    className = "",
    invalid = false,
    ...props
  }: ComponentProps<typeof Options.Trigger> & { invalid?: boolean | undefined }) {
    return (
      <Options.Trigger
        {...props}
        aria-invalid={invalid || props["aria-invalid"]}
        data-invalid={invalid ? "true" : undefined}
        className={`${styles.select} ${className}`}
      />
    );
  },
  Content({
    className = "",
    children,
    ...props
  }: Omit<ComponentProps<typeof Options.Content>, "asChild">) {
    const layer = useLayer(props.onEscapeKeyDown);
    return (
      <Options.Portal>
        <Options.Content
          position="popper"
          sideOffset={6}
          collisionPadding={8}
          {...props}
          {...layer}
          className={`${layers.menu} ${className}`}
        >
          <Options.Viewport>{children}</Options.Viewport>
        </Options.Content>
      </Options.Portal>
    );
  },
  Item({ children, ...props }: Omit<ComponentProps<typeof Options.Item>, "asChild">) {
    return (
      <Options.Item {...props}>
        <Options.ItemText>{children}</Options.ItemText>
        <Options.ItemIndicator>
          <Icon name="check" size="sm" />
        </Options.ItemIndicator>
      </Options.Item>
    );
  },
};
