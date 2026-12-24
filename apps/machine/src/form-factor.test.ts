import { expect, test } from "vitest";
import { chassisFormFactor, macFormFactor } from "./form-factor.ts";

test("Mac families are classified from the system product name", () => {
  expect(macFormFactor("Mac mini")).toBe("mini");
  expect(macFormFactor("Mac Studio")).toBe("mini");
  expect(macFormFactor("MacBook Pro")).toBe("laptop");
  expect(macFormFactor("MacBook Air")).toBe("laptop");
  expect(macFormFactor("iMac Pro")).toBe("all-in-one");
  expect(macFormFactor("Mac Pro")).toBe("desktop");
  expect(macFormFactor("Mac15,6")).toBeUndefined();
});

test("Linux uses the chassis instead of assuming every machine is a server", () => {
  expect(chassisFormFactor(10)).toBe("laptop");
  expect(chassisFormFactor(7)).toBe("desktop");
  expect(chassisFormFactor(13)).toBe("all-in-one");
  expect(chassisFormFactor(23)).toBe("server");
  expect(chassisFormFactor(35)).toBe("mini");
  expect(chassisFormFactor(3, "Amazon EC2")).toBe("server");
  expect(chassisFormFactor(2)).toBeUndefined();
});
