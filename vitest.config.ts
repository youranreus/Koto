import { defineConfig } from "vitest/config";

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
