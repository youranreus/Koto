import type { Device } from "../access.ts";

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
          {item.local ? "本机" : item.name}
        </button>
      ))}
    </div>
  );
}
