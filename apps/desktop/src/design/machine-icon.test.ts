import { expect, test } from "vitest";
import { machineIcon, machineIcons } from "./machine-icon.ts";

test("machine icons distinguish the five categories and legacy devices", () => {
  expect(machineIcon("mini")).toBe("mini-pc");
  expect(machineIcon("laptop")).toBe("laptop");
  expect(machineIcon("all-in-one")).toBe("desktop");
  expect(machineIcon("desktop")).toBe("pc-tower");
  expect(machineIcon("server")).toBe("server-rack");
  expect(machineIcon()).toBe("monitor");
});

test("a remote offline Mac mini and a local laptop can share a display name", () => {
  const icons = machineIcons({
    machineId: "remote",
    machines: [
      { machineId: "remote", name: "Desk", local: false, connected: false, formFactor: "mini" },
      { machineId: "local", name: "Desk", local: true, connected: true, formFactor: "laptop" },
    ],
  });
  expect(icons.current).toBe("mini-pc");
  expect(icons.byId.get("remote")).toBe(icons.current);
  expect(icons.footer).toBe("laptop");
});
