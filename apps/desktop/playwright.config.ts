import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./browser",
  workers: 1,
  updateSnapshots: "none",
  timeout: 15000,
  use: {
    locale: "zh-CN",
    deviceScaleFactor: 1,
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  },
});
