import { describe, expect, it } from "vitest";
import { parseRunnerArgs } from "./runner.ts";

describe("parseRunnerArgs", () => {
  it("defaults to both mode on port 5173 with browser opening enabled", () => {
    expect(parseRunnerArgs([], {})).toEqual({
      mode: "both",
      port: 5173,
      strictPort: false,
      openBrowser: true,
      headless: false,
    });
  });

  it("supports separate web and electron modes, explicit port, and no-open", () => {
    expect(parseRunnerArgs(["--mode=web", "--port=5199", "--no-open"], {})).toEqual({
      mode: "web",
      port: 5199,
      strictPort: true,
      openBrowser: false,
      headless: false,
    });

    expect(parseRunnerArgs(["--mode=electron", "--headless", "--cdp-port=9222"], {})).toEqual({
      mode: "electron",
      port: 5173,
      strictPort: false,
      openBrowser: false,
      headless: true,
      cdpPort: 9222,
    });
  });

  it("respects KOTO_DEV_NO_OPEN and CI environment flags", () => {
    expect(parseRunnerArgs([], { KOTO_DEV_NO_OPEN: "1" }).openBrowser).toBe(false);
    expect(parseRunnerArgs([], { CI: "true" }).openBrowser).toBe(false);
  });

  it("rejects unknown mode or invalid port", () => {
    expect(() => parseRunnerArgs(["--mode=invalid"], {})).toThrow();
    expect(() => parseRunnerArgs(["--port=-1"], {})).toThrow();
  });

  it("parses scenario and theme flags from CLI and environment and rejects invalid values", () => {
    expect(
      parseRunnerArgs(["--mode=both", "--scenario=approval", "--theme=dark", "--no-open"], {}),
    ).toEqual({
      mode: "both",
      port: 5173,
      strictPort: false,
      openBrowser: false,
      headless: false,
      scenario: "approval",
      theme: "dark",
    });

    expect(
      parseRunnerArgs([], { KOTO_DEV_SCENARIO: "offline", KOTO_DEV_THEME: "light", CI: "true" }),
    ).toEqual({
      mode: "both",
      port: 5173,
      strictPort: false,
      openBrowser: false,
      headless: false,
      scenario: "offline",
      theme: "light",
    });

    expect(() => parseRunnerArgs(["--scenario=nonexistent"], {})).toThrow();
    expect(() => parseRunnerArgs(["--theme=sepia"], {})).toThrow();
  });

  it("parses dev mode and isolated instance options", () => {
    expect(
      parseRunnerArgs(
        [
          "--mode=dev",
          "--instance=sandbox-a",
          "--data-dir=/tmp/koto-a",
          "--workspace=/tmp/koto-a/repo",
          "--harness=real",
          "--no-open",
        ],
        {},
      ),
    ).toEqual({
      mode: "dev",
      port: 5173,
      strictPort: false,
      openBrowser: false,
      headless: false,
      instance: "sandbox-a",
      dataDir: "/tmp/koto-a",
      workspaceDir: "/tmp/koto-a/repo",
      harnessMode: "real",
    });

    expect(() => parseRunnerArgs(["--mode=dev", "--harness=invalid"], {})).toThrow();
  });
});

it("starts the integrated window on its own real instance by default", () => {
  expect(parseRunnerArgs(["--mode=koto"], {})).toMatchObject({
    mode: "koto",
    harnessMode: "real",
    instance: "koto",
    openBrowser: false,
  });
});
