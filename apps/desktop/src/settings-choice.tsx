import { Select } from "@koto/design";
export function OptionList({
  label,
  value,
  items,
  change,
}: {
  label: string;
  value: string;
  items: { value: string; label: string }[];
  change: (value: string) => void;
}) {
  return (
    <Select.Root
      value={value || "__default__"}
      onValueChange={(v) => change(v === "__default__" ? "" : v)}
    >
      <Select.Trigger aria-label={label}>
        <Select.Value />
        <Select.Icon />
      </Select.Trigger>
      <Select.Content>
        {items.map((item) => (
          <Select.Item key={item.value} value={item.value || "__default__"}>
            {item.label}
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  );
}
