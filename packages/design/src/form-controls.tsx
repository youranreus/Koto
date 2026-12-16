import * as RadixRadio from "@radix-ui/react-radio-group";
import {
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import styles from "./form-controls.module.css";
import { Icon, type IconName } from "./widgets.tsx";

export interface SearchInputProps extends Omit<ComponentProps<"input">, "type" | "onChange"> {
  value?: string | undefined;
  defaultValue?: string | undefined;
  invalid?: boolean | undefined;
  onValueChange?: ((next: string) => void) | undefined;
  onChange?: ComponentProps<"input">["onChange"];
}

export function SearchInput({
  value,
  defaultValue = "",
  invalid = false,
  disabled = false,
  className = "",
  onValueChange,
  onChange,
  onKeyDown,
  placeholder = "搜索…",
  ...props
}: SearchInputProps) {
  const isControlled = value !== undefined;
  const [innerValue, setInnerValue] = useState(defaultValue);
  const currentValue = isControlled ? value : innerValue;
  const inputRef = useRef<HTMLInputElement>(null);

  const updateValue = (next: string) => {
    if (!isControlled) setInnerValue(next);
    onValueChange?.(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === "Escape" &&
      currentValue.length > 0 &&
      !event.nativeEvent.isComposing &&
      event.nativeEvent.keyCode !== 229
    ) {
      event.preventDefault();
      event.stopPropagation();
      updateValue("");
      return;
    }
    onKeyDown?.(event);
  };

  return (
    <div
      className={`${styles.searchWrap} ${className}`}
      data-invalid={invalid ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
    >
      <span className={styles.searchIcon} aria-hidden="true">
        <Icon name="search" size="sm" />
      </span>
      <input
        {...props}
        ref={inputRef}
        type="search"
        value={currentValue}
        disabled={disabled}
        placeholder={placeholder}
        aria-invalid={invalid || props["aria-invalid"]}
        className={styles.searchInput}
        onChange={(event) => {
          updateValue(event.target.value);
          onChange?.(event);
        }}
        onKeyDown={handleKeyDown}
      />
      {currentValue.length > 0 && !disabled && (
        <button
          type="button"
          className={styles.searchClear}
          aria-label="清空搜索"
          onClick={() => {
            updateValue("");
            inputRef.current?.focus();
          }}
        >
          <Icon name="x" size="xs" />
        </button>
      )}
    </div>
  );
}

export interface CheckboxProps {
  label?: ReactNode | undefined;
  description?: ReactNode | undefined;
  checked?: boolean | "indeterminate" | undefined;
  defaultChecked?: boolean | undefined;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  id?: string | undefined;
  name?: string | undefined;
  className?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-describedby"?: string | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
}

export function Checkbox({
  label,
  description,
  checked,
  defaultChecked = false,
  disabled = false,
  invalid = false,
  id,
  name,
  className = "",
  onCheckedChange,
  ...aria
}: CheckboxProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const isControlled = checked !== undefined;
  const [innerChecked, setInnerChecked] = useState(defaultChecked);
  const current = isControlled ? checked : innerChecked;
  const isIndeterminate = current === "indeterminate";
  const isChecked = current === true;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = isIndeterminate;
    }
  }, [isIndeterminate]);

  const state = isIndeterminate ? "indeterminate" : isChecked ? "checked" : "unchecked";

  return (
    <label
      htmlFor={inputId}
      className={`${styles.checkRow} ${className}`}
      data-state={state}
      data-disabled={disabled ? "true" : undefined}
      data-invalid={invalid ? "true" : undefined}
    >
      <input
        ref={inputRef}
        id={inputId}
        name={name}
        type="checkbox"
        className={styles.checkNative}
        checked={isChecked}
        disabled={disabled}
        aria-checked={isIndeterminate ? "mixed" : isChecked}
        aria-invalid={invalid || undefined}
        aria-label={aria["aria-label"]}
        aria-describedby={aria["aria-describedby"]}
        onChange={(event) => {
          const next = isIndeterminate ? true : event.target.checked;
          if (!isControlled) setInnerChecked(next);
          onCheckedChange?.(next);
        }}
      />
      <span className={styles.checkBox} aria-hidden="true">
        {isIndeterminate ? (
          <span className={styles.indeterminateDash} />
        ) : isChecked ? (
          <Icon name="check" size="xs" />
        ) : null}
      </span>
      {(label || description) && (
        <span className={styles.checkText}>
          {label && <span>{label}</span>}
          {description && <span className={styles.checkDesc}>{description}</span>}
        </span>
      )}
    </label>
  );
}

function RadioGroupRoot({
  className = "",
  orientation = "vertical",
  ...props
}: ComponentProps<typeof RadixRadio.Root>) {
  return (
    <RadixRadio.Root
      orientation={orientation}
      {...props}
      className={`${styles.radioGroup} ${className}`}
    />
  );
}

function RadioGroupItem({
  label,
  description,
  invalid = false,
  disabled = false,
  className = "",
  id,
  ...props
}: ComponentProps<typeof RadixRadio.Item> & {
  label?: ReactNode | undefined;
  description?: ReactNode | undefined;
  invalid?: boolean | undefined;
}) {
  const autoId = useId();
  const itemId = id ?? autoId;
  return (
    <label
      htmlFor={itemId}
      className={`${styles.radioRow} ${className}`}
      data-disabled={disabled ? "true" : undefined}
    >
      <RadixRadio.Item
        {...props}
        id={itemId}
        disabled={disabled}
        aria-invalid={invalid || props["aria-invalid"]}
        data-invalid={invalid ? "true" : undefined}
        className={styles.radioButton}
      >
        <RadixRadio.Indicator className={styles.radioDot} />
      </RadixRadio.Item>
      {(label || description) && (
        <span className={styles.checkText}>
          {label && <span>{label}</span>}
          {description && <span className={styles.checkDesc}>{description}</span>}
        </span>
      )}
    </label>
  );
}

export const RadioGroup = {
  Root: RadioGroupRoot,
  Item: RadioGroupItem,
};

export interface SliderProps {
  label?: string | undefined;
  min?: number | undefined;
  max?: number | undefined;
  step?: number | undefined;
  value?: number | undefined;
  defaultValue?: number | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  "aria-label"?: string | undefined;
  formatValue?: ((value: number) => string) | undefined;
  onValueChange?: ((value: number) => void) | undefined;
}

export function Slider({
  label,
  min = 0,
  max = 100,
  step = 1,
  value,
  defaultValue = min,
  disabled = false,
  className = "",
  formatValue,
  onValueChange,
  ...aria
}: SliderProps) {
  const id = useId();
  const isControlled = value !== undefined;
  const [innerValue, setInnerValue] = useState(defaultValue);
  const current = isControlled ? value : innerValue;
  const span = Math.max(max - min, 1);
  const percent = Math.max(0, Math.min(100, ((current - min) / span) * 100));

  return (
    <div className={`${styles.sliderWrap} ${className}`}>
      {(label || formatValue) && (
        <div className={styles.sliderHeader}>
          {label && (
            <label htmlFor={id} className={styles.sliderLabel}>
              {label}
            </label>
          )}
          <span className={styles.sliderValue}>
            {formatValue ? formatValue(current) : String(current)}
          </span>
        </div>
      )}
      <div className={styles.sliderTrackHost}>
        <div className={styles.sliderTrackBg} aria-hidden="true">
          <div className={styles.sliderTrackFill} style={{ width: `${percent}%` }} />
        </div>
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={current}
          disabled={disabled}
          aria-label={aria["aria-label"] ?? label}
          className={styles.sliderInput}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (!isControlled) setInnerValue(next);
            onValueChange?.(next);
          }}
        />
      </div>
    </div>
  );
}

export interface SegmentedOption {
  value: string;
  label: string;
  icon?: IconName | undefined;
  disabled?: boolean | undefined;
}

export interface SegmentedControlProps {
  options: readonly SegmentedOption[];
  value?: string | undefined;
  defaultValue?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  "aria-label"?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
}

export function SegmentedControl({
  options,
  value,
  defaultValue,
  disabled = false,
  className = "",
  onValueChange,
  ...aria
}: SegmentedControlProps) {
  const isControlled = value !== undefined;
  const [innerValue, setInnerValue] = useState(defaultValue ?? options[0]?.value ?? "");
  const currentValue = isControlled ? value : innerValue;

  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  const optionCount = options.length;

  useLayoutEffect(() => {
    if (optionCount === 0) return;
    const measure = () => {
      const active = itemRefs.current.get(currentValue);
      if (!active) {
        setIndicator(null);
        return;
      }
      setIndicator({ left: active.offsetLeft, width: active.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !containerRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(containerRef.current);
    for (const el of itemRefs.current.values()) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [currentValue, optionCount]);

  return (
    <RadixRadio.Root
      ref={containerRef}
      value={currentValue}
      disabled={disabled}
      orientation="horizontal"
      aria-label={aria["aria-label"]}
      className={`${styles.segmented} ${className}`}
      onValueChange={(next) => {
        if (!isControlled) setInnerValue(next);
        onValueChange?.(next);
      }}
    >
      {indicator && indicator.width > 0 && (
        <span
          className={styles.segmentedIndicator}
          data-koto-segment-indicator="true"
          aria-hidden="true"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
        />
      )}
      {options.map((opt) => (
        <RadixRadio.Item
          key={opt.value}
          value={opt.value}
          disabled={disabled || opt.disabled}
          className={styles.segmentedItem}
          ref={(node) => {
            if (node) itemRefs.current.set(opt.value, node);
            else itemRefs.current.delete(opt.value);
          }}
        >
          {opt.icon && <Icon name={opt.icon} size="xs" />}
          <span>{opt.label}</span>
        </RadixRadio.Item>
      ))}
    </RadixRadio.Root>
  );
}

export function FieldError({
  id,
  children,
  className = "",
}: {
  id?: string | undefined;
  children?: ReactNode;
  className?: string | undefined;
}) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className={`${styles.fieldError} ${className}`}>
      {children}
    </p>
  );
}
