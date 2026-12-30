/// <reference path="./css.d.ts" />
import * as RadixRadioGroup from "@radix-ui/react-radio-group";
import type { ComponentProps } from "react";
import styles from "./controls.module.css";

export type ButtonVariant = "primary" | "accent" | "secondary" | "ghost" | "quiet" | "danger";
export type ButtonSize = "sm" | "md" | "lg";
export type ButtonShape = "rect" | "square" | "circle";

export function Button({
  variant = "secondary",
  size = "md",
  shape = "rect",
  disabled,
  loading = false,
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: ButtonShape;
  loading?: boolean;
}) {
  return (
    <button
      {...props}
      type={type}
      className={`${styles.button} ${className}`}
      data-size={size}
      data-variant={variant}
      data-shape={shape}
      disabled={disabled || loading}
      aria-busy={loading}
    />
  );
}

function Root({ className = "", ...props }: ComponentProps<typeof RadixRadioGroup.Root>) {
  return <RadixRadioGroup.Root {...props} className={`${styles.group} ${className}`} />;
}
function Item({ className = "", ...props }: ComponentProps<typeof RadixRadioGroup.Item>) {
  return <RadixRadioGroup.Item {...props} className={`${styles.option} ${className}`} />;
}
export const ChoiceGroup = { Root, Item };

export function TextArea({
  className = "",
  invalid = false,
  ...props
}: ComponentProps<"textarea"> & { invalid?: boolean | undefined }) {
  return (
    <textarea
      {...props}
      aria-invalid={invalid || props["aria-invalid"]}
      data-invalid={invalid ? "true" : undefined}
      className={`${styles.textArea} ${className}`}
    />
  );
}

export function Input({
  className = "",
  invalid = false,
  ...props
}: ComponentProps<"input"> & { invalid?: boolean | undefined }) {
  return (
    <input
      {...props}
      aria-invalid={invalid || props["aria-invalid"]}
      data-invalid={invalid ? "true" : undefined}
      className={`${styles.input} ${className}`}
    />
  );
}

export { CascadeMenu, type CascadeMenuItem } from "./cascade-menu.tsx";
export * from "./composer.tsx";
export {
  CopyButton,
  type CopyButtonProps,
  HoverTip,
  type HoverTipProps,
  StatusBanner,
  type StatusBannerProps,
  type ToastInput,
  type ToastItem,
  ToastStack,
  TooltipGroup,
  type TooltipTimingEvent,
  useToastQueue,
} from "./feedback.tsx";
export { FileIcon } from "./file-icon.tsx";
export {
  Checkbox,
  type CheckboxProps,
  FieldError,
  RadioGroup,
  SearchInput,
  type SearchInputProps,
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentedOption,
  Slider,
  type SliderProps,
} from "./form-controls.tsx";
export {
  AlertDialog,
  ContextMenu,
  DesignProvider,
  Dialog,
  DropdownMenu,
  detectSystemScrollbarMode,
  Popover,
  type ReducedMotionPreference,
  resolveTypographyVars,
  type ScrollbarMode,
  type ThemeMode,
  Tooltip,
  type TypographyPreferences,
} from "./layers.tsx";
export { MachineIcon, MachineIcons } from "./machine-icon.tsx";
export { Markdown, type ReadingActions } from "./markdown.tsx";
export {
  extractKotoReferenceUris,
  formatKotoMentionToken,
  type KotoReferenceKind,
  kotoReferenceKind,
  skillDisplayName,
  workspacePath,
} from "./mentions.ts";
export { type PaneState, SplitPane } from "./split-pane.tsx";
export { Transcript, type TranscriptRow } from "./transcript.tsx";
export {
  ICON_NAMES,
  Icon,
  type IconName,
  Keycap,
  PickerTrigger,
  Select,
  Switch,
  Tabs,
  Toolbar,
} from "./widgets.tsx";
