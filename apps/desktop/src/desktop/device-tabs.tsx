import { Icon } from "@koto/design";
import type { Device } from "../access.ts";
import { machineIcon } from "../design/machine-icon.ts";

export function deviceLabel(item: Device) {
  if (!item.local) return item.name;
  const name = item.name.trim();
  return !name || name === item.machineId || name === "本机" ? "本机" : `${name}（本机）`;
}

export function DeviceTabs({
  devices,
  selected,
  onSelect,
}: {
  devices: readonly Device[];
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  if (devices.length < 2) return null;
  return (
    <div className="dailyDeviceTabs" role="tablist" aria-label="选择设备">
      {devices.map((item) => (
        <button
          key={item.machineId}
          type="button"
          role="tab"
          aria-selected={item.machineId === selected}
          className="settingsPillBtn"
          onClick={() => onSelect(item.machineId)}
        >
          <Icon name={machineIcon(item.formFactor)} size="sm" />
          {deviceLabel(item)}
        </button>
      ))}
    </div>
  );
}
