import { type ComponentProps, createContext, useContext } from "react";
import { extractKotoReferenceUris } from "./mentions.ts";
import { Icon, type IconName } from "./widgets.tsx";

export const MachineIcons = createContext<{
  byId: ReadonlyMap<string, IconName>;
  current: IconName;
  footer: IconName;
}>({ byId: new Map(), current: "monitor", footer: "laptop" });

type Target = "current" | "footer" | { machineId: string } | { uri: string } | { token: string };

function machineId(target: Exclude<Target, string>) {
  if ("machineId" in target) return target.machineId;
  const uri = "uri" in target ? target.uri : extractKotoReferenceUris(target.token)[0];
  const segment = uri?.match(/^koto:\/\/machine\/([^/?#]+)$/)?.[1];
  if (!segment) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

export function MachineIcon({
  target,
  size = "base",
  motion,
}: {
  target: Target;
  motion?: ComponentProps<typeof Icon>["motion"];
  size?: ComponentProps<typeof Icon>["size"];
}) {
  const icons = useContext(MachineIcons);
  const name = typeof target === "string" ? icons[target] : icons.byId.get(machineId(target) ?? "");
  return <Icon name={name ?? "monitor"} size={size} motion={motion} />;
}
