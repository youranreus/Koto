import { expect, test, vi } from "vitest";
import { manualUpdate, showUpdateReceipt } from "./update-main.ts";

const fake = vi.hoisted(() => ({
  load: vi.fn(),
  showErrorBox: vi.fn(),
  inspect: vi.fn(),
  exchange: vi.fn(),
  prepare: vi.fn(),
  save: vi.fn(),
  showMessageBoxSync: vi.fn((_options: Electron.MessageBoxSyncOptions) => 0),
}));
vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "1.0.1", getPath: () => "/fake" },
  dialog: fake,
}));
vi.mock("./update-macos.ts", () => ({
  updateReceipt: () => fake,
  bundleInspector: () => fake.inspect,
  exchangeBundles: fake.exchange,
  systemTool: async () => ({ stdout: "probe failed" }),
}));
vi.mock("node:fs", () => ({
  realpathSync: (path: string) => path,
  lstatSync: () => ({ isDirectory: () => true }),
}));
vi.mock("node:fs/promises", () => ({
  mkdtemp: async () => "/fake/.koto-update-AbC123",
  realpath: async (path: string) => path,
  rm: vi.fn(),
}));
vi.mock("./service-settings.ts", () => ({
  serviceRecovery: "请点「启用服务」",
  serviceHost: () => ({}),
  prepareForUpdate: fake.prepare,
}));
vi.mock("./native.ts", () => ({
  enableEmbedded: () => {
    throw Error();
  },
}));
vi.mock("./managed.ts", () => ({ checkStopped: vi.fn() }));

test("a matching version never proves a working restart or dismisses recovery without consent", () => {
  const old = process.execPath;
  try {
    process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
    fake.load.mockReturnValue({
      backup: ".koto-update-AbC123",
      version: "1.0.1",
      phase: "restarting",
    });
    showUpdateReceipt("/fake");
    expect(fake.showMessageBoxSync).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("确认"),
        detail: expect.stringContaining(".koto-update-AbC123"),
      }),
    );
    expect(fake.save).not.toHaveBeenCalled();
    fake.showMessageBoxSync.mockReturnValueOnce(1);
    showUpdateReceipt("/fake");
    expect(fake.save).toHaveBeenCalledWith(null);
  } finally {
    process.execPath = old;
  }
});

test.each(["exchanging", "exchanged", "rollingBack", undefined])(
  "an interrupted %s warns that neither slot is confirmed",
  (phase) => {
    const old = process.execPath;
    try {
      process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
      fake.load.mockReturnValue({ backup: ".koto-update-AbC123", version: "1.0.1", phase });
      showUpdateReceipt("/fake");
      expect(fake.showMessageBoxSync).not.toHaveBeenLastCalledWith(
        expect.objectContaining({ detail: expect.stringContaining("启用服务") }),
      );
      expect(fake.showMessageBoxSync).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("无法确认"),
          detail: expect.stringContaining("recover-update.ts"),
        }),
      );
    } finally {
      process.execPath = old;
    }
  },
);

test.each([
  "rollback threw",
  "missing backup",
  "lost original before exchange",
  "verified rollback",
  "cancelled stop, verified original",
  "cancelled stop, missing original",
])("immediate and persisted advice after %s", async (scenario) => {
  const old = process.execPath;
  try {
    process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
    vi.clearAllMocks();
    fake.load.mockReturnValue(null);
    fake.showMessageBoxSync.mockReturnValueOnce(1);
    let swapped = false,
      prepared = false;
    fake.prepare.mockImplementation(async (_host, _changes, _embedded, _signal, checkpoint) => {
      prepared = true;
      if (scenario.startsWith("cancelled stop")) {
        checkpoint("stopCommitted");
        return { ok: false, message: "请点「启用服务」" };
      }
      if (scenario === "lost original before exchange") checkpoint("unregistered");
      return { ok: true };
    });
    fake.exchange.mockImplementation(() => {
      if (swapped && scenario === "rollback threw") throw Error();
      swapped = !swapped;
    });
    fake.inspect.mockImplementation(async (path: string) => {
      const original = path.startsWith("/Applications/") !== swapped;
      if (
        original &&
        ((prepared &&
          (scenario === "lost original before exchange" ||
            scenario === "cancelled stop, missing original")) ||
          (swapped && scenario === "missing backup"))
      )
        throw Error();
      return {
        version: original ? "1.0.1" : "1.0.2",
        payload: "same",
        seal: original ? "old" : "new",
      };
    });
    const result = await manualUpdate(
      "local",
      { isFocused: () => true } as Electron.BrowserWindow,
      () => true,
      true,
      new AbortController().signal,
      async () => "/fake/KotoMac.app",
    );
    expect(result.ok).toBe(false);
    if (scenario === "cancelled stop, missing original")
      expect(result.message).not.toContain("启用服务");
    expect(fake.showErrorBox).toHaveBeenCalledOnce();
    const marker = fake.save.mock.calls.at(-1)?.[0];
    expect(marker).toBeTruthy();
    fake.load.mockReturnValue(marker);
    showUpdateReceipt("/fake");
    for (const detail of [
      fake.showErrorBox.mock.calls.at(-1)?.[1],
      fake.showMessageBoxSync.mock.lastCall?.[0].detail,
    ]) {
      if (scenario === "verified rollback" || scenario === "cancelled stop, verified original")
        expect(detail).toContain("启用服务");
      else {
        expect(detail).not.toContain("启用服务");
        expect(detail).toContain("核验");
      }
    }
  } finally {
    process.execPath = old;
  }
});
