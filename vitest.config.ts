import { defineConfig } from "vitest/config";

// Koto terminals inherit the desktop's production environment. Set this before
// workers import React, whose production build omits act().
process.env.NODE_ENV = "test";

// Tests supply their own credentials and start independent Machine processes.
for (const key of [
  "CURSOR_API_KEY",
  "KOTO_DESKTOP_PID",
  "KOTO_MACHINE_MANAGED_BY",
  "KOTO_MACHINE_EXECUTABLE_PATH",
  "KOTO_MACHINE_VERSION",
  "KOTO_MACHINE_DRAIN_TIMEOUT_MS",
]) {
  delete process.env[key];
}

export default defineConfig({
  test: {
    include: [
      "tests/**/*.test.ts",
      "apps/*/src/**/*.test.ts",
      "apps/*/dev/**/*.test.ts",
      "packages/*/src/**/*.test.ts",
    ],
  },
});
