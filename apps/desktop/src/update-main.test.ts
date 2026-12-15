import { expect, test, vi } from "vitest";
import { showUpdateReceipt } from "./update-main.ts";

const fake = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  showMessageBoxSync: vi.fn(() => 0),
}));
vi.mock("electron", () => ({ app: { isPackaged: true, getVersion: () => "1.0.1" }, dialog: fake }));
vi.mock("./update-macos.ts", () => ({ updateReceipt: () => fake }));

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

test.each(["exchanging", "rollingBack"])(
  "an interrupted %s warns that neither slot is confirmed",
  (phase) => {
    const old = process.execPath;
    try {
      process.execPath = "/Applications/KotoMac.app/Contents/MacOS/KotoMac";
      fake.load.mockReturnValue({ backup: ".koto-update-AbC123", version: "1.0.1", phase });
      showUpdateReceipt("/fake");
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
