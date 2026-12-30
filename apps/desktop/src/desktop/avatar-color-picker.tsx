import { Button, Input, PickerTrigger, Popover } from "@koto/design";
import { type PointerEvent, useId, useState } from "react";

type Props = { value: string; onChange: (color: string) => void };
type HSV = { h: number; s: number; v: number };

function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
}

function hex(channels: number[]) {
  return "#" + channels.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
}

function toHSV(color: string, fallbackHue = 0): HSV {
  const [r = 0, g = 0, b = 0] = rgb(color).map((n) => n / 255);
  const v = Math.max(r, g, b);
  const delta = v - Math.min(r, g, b);
  if (!delta) return { h: fallbackHue, s: 0, v };
  const sector = v === r ? (g - b) / delta : v === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return { h: (sector * 60 + 360) % 360, s: delta / v, v };
}

function toHex({ h, s, v }: HSV) {
  return hex(
    [5, 3, 1].map((n) => {
      const k = (n + h / 60) % 6;
      return 255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    }),
  );
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));

function Palette({ value, onChange }: Props) {
  // Preserve hue when dragging through grey and saturation when dragging through black.
  const [hsv, setHSV] = useState(() => toHSV(value));
  const [draft, setDraft] = useState<string>();
  const channelId = useId();
  const channels = rgb(value);
  const [emptyChannel, setEmptyChannel] = useState<number>();
  const [failed, setFailed] = useState(false);
  const EyeDropper = (
    window as Window & {
      EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> };
    }
  ).EyeDropper;

  function update(next: HSV) {
    setHSV(next);
    onChange(toHex(next));
  }

  function pick(color: string) {
    setHSV(toHSV(color, hsv.h));
    onChange(color.toLowerCase());
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    update({
      h: hsv.h,
      s: clamp((e.clientX - box.left) / box.width),
      v: clamp((box.bottom - e.clientY) / box.height),
    });
  }

  return (
    <>
      <div
        className="paSpectrum"
        style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
        role="slider"
        tabIndex={0}
        aria-label="饱和度和明度"
        aria-valuenow={Math.round(hsv.s * 100)}
        aria-valuetext={`饱和度 ${Math.round(hsv.s * 100)}%，明度 ${Math.round(hsv.v * 100)}%`}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.1 : 0.01;
          const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowDown" ? -step : e.key === "ArrowUp" ? step : 0;
          if (!dx && !dy) return;
          e.preventDefault();
          update({ ...hsv, s: clamp(hsv.s + dx), v: clamp(hsv.v + dy) });
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
        }}
      >
        <span
          style={{ left: hsv.s * 100 + "%", bottom: hsv.v * 100 + "%", backgroundColor: value }}
        />
      </div>
      <input
        className="paHue"
        type="range"
        aria-label="色相"
        min={0}
        max={360}
        value={hsv.h}
        onChange={(e) => update({ ...hsv, h: e.target.valueAsNumber })}
      />
      <div className="paColorRow">
        <Input
          aria-label="十六进制颜色"
          value={draft ?? value.toUpperCase()}
          maxLength={7}
          onFocus={(e) => e.target.select()}
          onBlur={() => setDraft(undefined)}
          onChange={(e) => {
            const text = e.target.value;
            setDraft(text);
            if (/^#?[\da-f]{6}$/i.test(text)) pick("#" + text.replace("#", ""));
          }}
        />
        {EyeDropper && (
          <Button
            variant="ghost"
            onClick={async () => {
              setFailed(false);
              try {
                pick((await new EyeDropper().open()).sRGBHex);
              } catch (error) {
                if (!(error instanceof DOMException && error.name === "AbortError"))
                  setFailed(true);
              }
            }}
          >
            屏幕取色
          </Button>
        )}
      </div>
      <div className="paColorRow">
        {["R", "G", "B"].map((name, index) => (
          <label key={name} htmlFor={`${channelId}-${name}`}>
            {name}
            <Input
              id={`${channelId}-${name}`}
              type="number"
              min={0}
              max={255}
              value={emptyChannel === index ? "" : channels[index]}
              onBlur={() => setEmptyChannel(undefined)}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                if (!e.target.value) {
                  setEmptyChannel(index);
                  return;
                }
                const n = e.target.valueAsNumber;
                if (!Number.isInteger(n) || n < 0 || n > 255) return;
                setEmptyChannel(undefined);
                pick(hex(channels.with(index, n)));
              }}
            />
          </label>
        ))}
      </div>
      {failed && <small role="alert">无法读取屏幕颜色，请重试</small>}
    </>
  );
}

export function AvatarColorPicker(props: Props) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <PickerTrigger aria-label="自定义颜色">
          <span className="paColorChip" style={{ backgroundColor: props.value }} />
        </PickerTrigger>
      </Popover.Trigger>
      <Popover.Content align="end" className="paPalette" aria-label="自定义颜色">
        <Palette {...props} />
      </Popover.Content>
    </Popover.Root>
  );
}
