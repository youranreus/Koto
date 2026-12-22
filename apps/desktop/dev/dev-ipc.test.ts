import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isAllowedDevRequest, isLoopbackDevUrl, isTrustedDevRequest } from "./dev-ipc.ts";

describe("dev IPC and request boundaries", () => {
  const origin = "http://127.0.0.1:5173";

  it("registers every request channel used by the shared preload in both main processes", () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const requests = new Set(
      Array.from(
        source("../src/preload.ts").matchAll(/ipcRenderer\.invoke\(\s*(\w+)/g),
        (m) => m[1],
      ),
    );
    expect(requests.size).toBeGreaterThan(0);
    for (const entry of ["./dev-main.ts", "../src/main.ts"]) {
      const handlers = new Set(
        Array.from(source(entry).matchAll(/ipcMain\.handle\(\s*(\w+)/g), (m) => m[1]),
      );
      expect(
        [...requests].filter((name) => !handlers.has(name)),
        entry,
      ).toEqual([]);
    }
  });

  it("validates loopback dev server URLs strictly", () => {
    expect(isLoopbackDevUrl("http://127.0.0.1:5173")).toBe(true);
    expect(isLoopbackDevUrl("http://localhost:5173/app")).toBe(true);
    expect(isLoopbackDevUrl("https://example.com")).toBe(false);
    expect(isLoopbackDevUrl("file:///etc/hosts")).toBe(false);
    expect(isLoopbackDevUrl("not-a-url")).toBe(false);
  });

  it("trusts only the live Electron window mainFrame serving the dev app route", () => {
    const mainFrame = { url: `${origin}/app` };
    const sender = { mainFrame };
    expect(isTrustedDevRequest(sender, { sender, senderFrame: mainFrame }, origin)).toBe(true);

    const themedFrame = { url: `${origin}/app?theme=dark` };
    const themedSender = { mainFrame: themedFrame };
    expect(
      isTrustedDevRequest(themedSender, { sender: themedSender, senderFrame: themedFrame }, origin),
    ).toBe(true);

    const foreignSender = { mainFrame };
    const childFrame = { url: `${origin}/app` };
    const wrongPath = { url: `${origin}/review` };
    const wrongOrigin = { url: "http://127.0.0.1:9999/app" };
    const remote = { url: "https://example.org/app" };

    expect(
      isTrustedDevRequest(sender, { sender: foreignSender, senderFrame: mainFrame }, origin),
    ).toBe(false);
    expect(isTrustedDevRequest(sender, { sender, senderFrame: childFrame }, origin)).toBe(false);
    expect(isTrustedDevRequest(sender, { sender, senderFrame: null }, origin)).toBe(false);
    expect(
      isTrustedDevRequest(
        { mainFrame: wrongPath },
        { sender: { mainFrame: wrongPath }, senderFrame: wrongPath },
        origin,
      ),
    ).toBe(false);
    const wrongOriginSender = { mainFrame: wrongOrigin };
    expect(
      isTrustedDevRequest(
        wrongOriginSender,
        { sender: wrongOriginSender, senderFrame: wrongOrigin },
        origin,
      ),
    ).toBe(false);
    const remoteSender = { mainFrame: remote };
    expect(
      isTrustedDevRequest(remoteSender, { sender: remoteSender, senderFrame: remote }, origin),
    ).toBe(false);
  });

  it("allows only dev server http/ws traffic and data URIs in the Electron dev window", () => {
    expect(isAllowedDevRequest(`${origin}/app`, origin)).toBe(true);
    expect(isAllowedDevRequest(`${origin}/@vite/client`, origin)).toBe(true);
    expect(isAllowedDevRequest("ws://127.0.0.1:5173/", origin)).toBe(true);
    expect(isAllowedDevRequest("data:image/png;base64,AAAA", origin)).toBe(true);
    expect(isAllowedDevRequest("https://example.invalid/", origin)).toBe(false);
    expect(isAllowedDevRequest("file:///etc/hosts", origin)).toBe(false);
    expect(isAllowedDevRequest("http://127.0.0.1:9999/app", origin)).toBe(false);
  });
});
