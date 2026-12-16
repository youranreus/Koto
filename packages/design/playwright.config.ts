import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:6107";

export default defineConfig({
  testDir: "./browser",
  workers: 1,
  use: {
    screenshot: "only-on-failure",
    baseURL,
    viewport: { width: 1024, height: 768 },
    locale: "zh-CN",
    deviceScaleFactor: 1,
  },
  webServer: {
    command: "pnpm storybook --no-open --exact-port",
    url: `${baseURL}/index.json`,
    timeout: 90000,
  },
});
