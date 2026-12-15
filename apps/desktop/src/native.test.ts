import { describe, expect, test, vi } from "vitest";
import {
  registerForTest,
  registrationEnvironmentMatches,
  requestAutomationForTest,
  statusOf,
} from "./native.ts";

describe("Main native boundary", () => {
  test("native load failure leaves authorization undecided and uses the default browser", async () => {
    expect(
      await statusOf(() => {
        throw Error("load");
      }),
    ).toEqual({
      service: "unknown",
      automation: "unknown",
      disk: "unknown",
      browsers: [],
    });
  });
  test("browser failure preserves independent probes", async () => {
    expect(
      await statusOf(() => ({
        service: () => "enabled",
        automation: async () => "denied" as const,
        disk: () => "unknown",
        browsers: () => {
          throw Error("unavailable");
        },
        register: vi.fn(),
      })),
    ).toEqual({ service: "enabled", automation: "denied", disk: "unknown", browsers: [] });
  });
});

describe("explicit isolation-only registration probe", () => {
  test.each(["enabled", "requiresApproval", "unknown", "notFound"] as const)(
    "blocks %s",
    (service) => {
      const register = vi.fn();
      expect(
        registerForTest(
          { service: () => service, register },
          () => true,
          () => true,
        ),
      ).toBe("blocked");
      expect(register).not.toHaveBeenCalled();
    },
  );
  test.each([
    [false, true],
    [true, false],
  ])("requires clean account and confirmation", (fresh, ok) => {
    const register = vi.fn();
    registerForTest(
      { service: () => "notRegistered", register },
      () => fresh,
      () => ok,
    );
    expect(register).not.toHaveBeenCalled();
  });
  test("rechecks ownership after confirmation and never takes over", () => {
    const register = vi.fn();
    const fresh = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    expect(registerForTest({ service: () => "notRegistered", register }, fresh, () => true)).toBe(
      "blocked",
    );
    expect(register).not.toHaveBeenCalled();
  });
  test("records pending approval and prevents duplicate launches", () => {
    let pending = false;
    const adapter = {
      service: () => (pending ? ("requiresApproval" as const) : ("notRegistered" as const)),
      register: vi.fn(() => {
        pending = true;
        return true;
      }),
    };
    expect(
      registerForTest(
        adapter,
        () => true,
        () => true,
      ),
    ).toBe("requiresApproval");
    expect(
      registerForTest(
        adapter,
        () => true,
        () => true,
      ),
    ).toBe("blocked");
    expect(adapter.register).toHaveBeenCalledTimes(1);
  });
});

describe("launchd registration environment", () => {
  const home = "/Users/test";
  test.each([
    ["", "", true],
    [`${home}\n`, "", true],
    ["/Users/other\n", "", false],
    [`${home} \n`, "", false],
    ["\n", "", false],
    ["", " \n", false],
    ["", "\n", false],
    ["", "/tmp/test\n", false],
    [undefined, "", false],
    ["", undefined, false],
  ] as const)(
    "HOME %j and KOTO_HOME %j allow registration: %s",
    (launchHome, override, expected) => {
      expect(
        registrationEnvironmentMatches(home, (key) => (key === "HOME" ? launchHome : override)),
      ).toBe(expected);
    },
  );
});

describe("explicit automation permission probe", () => {
  test.each([
    [false, true, true, "blocked"],
    [true, false, true, "blocked"],
    [true, true, false, "blocked"],
    [true, true, true, "granted"],
  ] as const)(
    "fresh %s, consent %s, still fresh %s",
    async (fresh, consent, stillFresh, expected) => {
      const request = vi.fn(async () => {});
      const eligible = vi.fn().mockReturnValueOnce(fresh).mockReturnValue(stillFresh);
      expect(await requestAutomationForTest(eligible, () => consent, request)).toBe(expected);
      expect(request).toHaveBeenCalledTimes(expected === "blocked" ? 0 : 1);
    },
  );
  test("a failed request never reports a grant", async () => {
    expect(
      await requestAutomationForTest(
        () => true,
        () => true,
        async () => {
          throw Error("unavailable");
        },
      ),
    ).toBe("unknown");
  });
});
