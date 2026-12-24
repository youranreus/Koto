import type { IconName } from "@koto/design";
import type { MachineFormFactor } from "@koto/protocol";
import type { View } from "../access.ts";

const icons = {
  laptop: "laptop",
  mini: "mini-pc",
  "all-in-one": "desktop",
  desktop: "pc-tower",
  server: "server-rack",
} satisfies Record<MachineFormFactor, IconName>;

export function machineIcon(formFactor?: MachineFormFactor): IconName {
  return formFactor && Object.hasOwn(icons, formFactor) ? icons[formFactor] : "monitor";
}

export function machineIcons({
  machines = [],
  machineId,
  mode,
}: Pick<View, "machines" | "machineId" | "mode">) {
  const byId = new Map(
    machines.map((item) => [item.machineId, machineIcon(item.formFactor)] as const),
  );
  const connected = machines.filter((item) => item.connected);
  const single = mode !== "remote" && connected.length === 1 ? connected[0] : undefined;
  return {
    byId,
    current: byId.get(machineId ?? "") ?? "monitor",
    footer: single ? machineIcon(single.formFactor) : ("laptop" as const),
  };
}
