/// <reference path="./css.d.ts" />
import * as RadioGroup from "@radix-ui/react-radio-group";
import type { ComponentProps } from "react";
import styles from "./controls.module.css";

export function Button({
  variant = "secondary",
  size = "md",
  disabled,
  loading = false,
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "quiet";
  size?: "sm" | "md";
  loading?: boolean;
}) {
  return (
    <button
      {...props}
      type={type}
      className={`${styles.button} ${className}`}
      data-size={size}
      data-variant={variant}
      disabled={disabled || loading}
      aria-busy={loading}
    />
  );
}

function Root({ className = "", ...props }: ComponentProps<typeof RadioGroup.Root>) {
  return <RadioGroup.Root {...props} className={`${styles.group} ${className}`} />;
}
function Item({ className = "", ...props }: ComponentProps<typeof RadioGroup.Item>) {
  return <RadioGroup.Item {...props} className={`${styles.option} ${className}`} />;
}
export const ChoiceGroup = { Root, Item };

export function TextArea({ className = "", ...props }: ComponentProps<"textarea">) {
  return <textarea {...props} className={`${styles.textArea} ${className}`} />;
}
