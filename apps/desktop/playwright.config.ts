import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./browser",
  workers: 1,
  timeout: 15000,
  use: {
    screenshot: "only-on-failure",
    locale: "zh-CN",
    deviceScaleFactor: 1,
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  },
});
