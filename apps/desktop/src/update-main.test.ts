import { expect, test, vi } from "vitest";
import { finishUpdate, manualUpdate, showUpdateReceipt } from "./update-main.ts";

const fake = vi.hoisted(() => ({
  move: vi.fn(),
  read: vi.fn(() => Buffer.from("helper")),
  identify: vi.fn(),
  load: vi.fn(),
  register: vi.fn(() => "enabled"),
  discover: vi.fn(async () => ({ managedBy: "app", pid: 432, ownerId: "a", epochId: "e" })),
  showErrorBox: vi.fn(),
  inspect: vi.fn(),
  exchange: vi.fn(),
  prepare: vi.fn(),
  stage: vi.fn(async () => "/fake/.koto-update-AbC123"),
  save: vi.fn(),
  showMessageBoxSync: vi.fn((_options: Electron.MessageBoxSyncOptions) => 0),
}));
vi.mock("./update-supervisor.ts", () => ({
  superviseRestart: vi.fn(async () => {
    throw Error();
  }),
}));
vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "1.0.1", getPath: () => "/fake" },
  dialog: fake,
}));
vi.mock("./update-macos.ts", () => ({
  verifyImage: vi.fn(),
  identifyUpdateTarget: fake.identify,
  updateReceipt: () => fake,
  bundleInspector: () => fake.inspect,
  exchangeBundles: fake.exchange,
  systemTool: async () => ({ stdout: "probe failed" }),
}));
vi.mock("node:fs", () => ({
  renameSync: fake.move,
  readFileSync: fake.read,
  writeFileSync: vi.fn(),
  realpathSync: (path: string) => path,
  lstatSync: () => ({ isDirectory: () => true }),
}));
vi.mock("node:fs/promises", () => ({
  copyFile: vi.fn(),
  mkdir: vi.fn(),
  mkdtemp: fake.stage,
  realpath: async (path: string) => path,
  rm: vi.fn(async () => {}),
}));
vi.mock("./service-settings.ts", () => ({
  serviceRecovery: "请点「启用服务」",
  serviceHost: () => ({
    installation: () => "verified",
    status: () => "enabled",
    free: () => true,
    owned: (pid: number) => pid === 432,
  }),
  prepareForUpdate: fake.prepare,
  unregisteredForUpdate: () => true,
}));
vi.mock("./update-source.ts", () => ({ verifyDigest: vi.fn() }));
vi.mock("./native.ts", () => ({
  enableEmbedded: fake.register,
}));
vi.mock("./managed.ts", () => ({ checkStopped: vi.fn(), discover: fake.discover }));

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

test("a restart ticket is bound to the original action, version and backup", async () => {
  const { matchRestart, restartTicket } = await import("./update-restart.ts");
  const backup = ".koto-update-AbC123";
  const ticket = restartTicket("none", "1.0.1", backup);
  const marker = { backup, version: "1.0.1", proof: ticket.proof, phase: "restarting" };
  expect(matchRestart([ticket.argument], "1.0.1", marker)).toBe("none");
  expect(
    matchRestart([ticket.argument.replace("none", "restore")], "1.0.1", marker),
  ).toBeUndefined();
  expect(matchRestart([ticket.argument], "1.0.2", marker)).toBeUndefined();
  expect(
    matchRestart([ticket.argument], "1.0.1", { ...marker, backup: `${backup}b` }),
  ).toBeUndefined();
  expect(matchRestart([], "1.0.1", marker)).toBeUndefined();
});

test.each(["restore", "reconnect", "none", "failed"] as const)(
  "verified relaunch handles %s exactly once",
  async (scenario) => {
    const { restartTicket } = await import("./update-restart.ts");
    const backup = ".koto-update-AbC123";
    const ticket = restartTicket(scenario === "failed" ? "restore" : scenario, "1.0.1", backup);
    const old = process.execPath;
    vi.clearAllMocks();
    process.argv.push(ticket.argument);
    try {
      process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
      fake.load.mockReturnValue({
        backup,
        version: "1.0.1",
        phase: "restarting",
        proof: ticket.proof,
      });
      const connect = vi.fn(async () => scenario !== "failed");
      const notice = await finishUpdate(
        "/fake",
        {} as Electron.BrowserWindow,
        () => true,
        () => true,
        connect,
      );
      expect(fake.register).toHaveBeenCalledTimes(
        scenario === "restore" || scenario === "failed" ? 1 : 0,
      );
      expect(connect).toHaveBeenCalledTimes(scenario === "none" ? 0 : 1);
      expect(fake.save.mock.calls[0]?.[0]).not.toHaveProperty("proof");
      if (scenario === "failed") {
        expect(notice).toBeUndefined();
        expect(fake.showMessageBoxSync).toHaveBeenCalledOnce();
        expect(fake.save).not.toHaveBeenCalledWith(null);
      } else {
        expect(notice).toContain("1.0.1");
        expect(fake.showMessageBoxSync).not.toHaveBeenCalled();
        expect(fake.save).toHaveBeenLastCalledWith(null);
      }
    } finally {
      process.execPath = old;
      process.argv.pop();
    }
  },
);

test("unverified exchange blocks embedded auto-start until recovery is acknowledged", async () => {
  const { pendingServiceRestart } = await import("./update-main.ts");
  const original = process.execPath;
  try {
    process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
    fake.load.mockReturnValue({
      backup: ".koto-update-AbC123",
      version: "1.0.1",
      phase: "exchanging",
    });
    expect(pendingServiceRestart("/fake")).toBe(true);
    fake.load.mockReturnValue(null);
    expect(pendingServiceRestart("/fake")).toBe(false);
  } finally {
    process.execPath = original;
  }
});

test("online update retains its authorization after focus loss and prompts only for interruption", async () => {
  const old = process.execPath;
  try {
    process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
    fake.load.mockReturnValue(null);
    vi.clearAllMocks();
    const busy = { ok: false, cancelled: true, message: "操作已取消。" };
    fake.inspect.mockImplementation(async (path: string) => ({
      version: path.startsWith("/Applications/") ? "1.0.1" : "1.0.2",
      payload: "same",
      seal: path,
    }));
    fake.prepare.mockImplementationOnce(async (host) => {
      expect(host.confirmUpdateInterrupt("2 个任务")).toBe(false);
      return busy;
    });
    const result = await manualUpdate(
      "install",
      { isFocused: () => false } as Electron.BrowserWindow,
      () => true,
      true,
      new AbortController().signal,
      async () => undefined,
      {
        path: "/fake/update.dmg",
        inspect: fake.inspect,
        timing: { verifyMs: 1, prepareMs: 2 },
        discard: vi.fn(),
        feed: {
          version: "1.0.2",
          date: "2026-12-28",
          notes: "",
          size: 1,
          sha: "",
          arch: "arm64",
          urls: [],
          history: [],
        },
      },
    );
    expect(result).toEqual(busy);
    expect(fake.showMessageBoxSync).toHaveBeenCalledOnce();
    expect(fake.showMessageBoxSync).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        buttons: ["取消", "强制安装并重启"],
        detail: expect.stringContaining("2 个任务"),
      }),
    );
    expect(fake.exchange).not.toHaveBeenCalled();
    expect(fake.save).toHaveBeenLastCalledWith(null);
  } finally {
    process.execPath = old;
  }
});

test.each([true, false])(
  "online installation uses the verified candidate (original trusted: %s)",
  async (trusted) => {
    const { superviseRestart } = await import("./update-supervisor.ts");
    const old = process.execPath;
    try {
      process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
      vi.clearAllMocks();
      fake.load.mockReturnValue(null);
      fake.identify.mockResolvedValue({ version: "1.0.1", id: "target" });
      fake.prepare.mockResolvedValueOnce({ ok: true });
      vi.mocked(superviseRestart).mockResolvedValueOnce(undefined);
      let swapped = false;
      fake.exchange.mockImplementation(() => {
        swapped = !swapped;
      });
      const inspect = vi.fn(async (path: string) => {
        const original = (path === "/Applications/KotoMac.app") !== swapped;
        if (original && !trusted) throw Error();
        return {
          version: original ? "1.0.1" : "1.0.2",
          payload: "same",
          seal: original ? "old" : "new",
        };
      });
      const result = await manualUpdate(
        "install",
        {} as Electron.BrowserWindow,
        () => true,
        false,
        new AbortController().signal,
        async () => undefined,
        {
          path: "/fake/update.dmg",
          inspect,
          timing: { verifyMs: 20, prepareMs: 40 },
          discard: vi.fn(),
          feed: {
            version: "1.0.2",
            date: "2026-12-28",
            notes: "更新",
            size: 1,
            sha: "",
            arch: "arm64",
            urls: [],
            history: [],
          },
        },
      );
      expect(result.installed).toBe(true);
      expect(fake.move).toHaveBeenCalledExactlyOnceWith(
        "/fake/update.dmg.prepared/KotoMac.app",
        "/fake/.koto-update-AbC123/KotoMac.app",
      );
      expect(fake.exchange).toHaveBeenCalledExactlyOnceWith(
        "/fake/.koto-update-AbC123/KotoMac.app/Contents/Resources/koto-machine/bin/node",
        "/Applications/KotoMac.app",
        "/fake/.koto-update-AbC123/KotoMac.app",
      );
      expect(fake.read).toHaveBeenCalledWith(
        "/fake/.koto-update-AbC123/KotoMac.app/Contents/Resources/app.asar/update-helper.cjs",
      );
      expect(fake.inspect).not.toHaveBeenCalled();
      expect(superviseRestart).toHaveBeenCalledOnce();
      expect(superviseRestart).toHaveBeenCalledWith(
        expect.objectContaining({
          version: "1.0.2",
          originalSeal: trusted ? "old" : null,
          installedSeal: "new",
          unchanged: trusted,
          argument: expect.stringMatching(/^--koto-update-restart=none-/),
        }),
        expect.any(Buffer),
      );
    } finally {
      process.execPath = old;
    }
  },
);
