import "../src/renderer-csp.ts";
import "../src/app.css";
import { DesignProvider, type ThemeMode } from "@koto/design";
import { createRoot } from "react-dom/client";
import type { DesktopBridge } from "../src/access.ts";
import { Workspace } from "../src/workspace-ui.tsx";
import { createInitialMockBridge } from "./mock-bridge.ts";

function readThemeParam(): ThemeMode | undefined {
  const value = new URLSearchParams(window.location.search).get("theme");
  if (value === "light" || value === "dark" || value === "system") return value;
  return undefined;
}

const bridge = (window as { koto?: DesktopBridge }).koto ?? createInitialMockBridge();
const theme = readThemeParam();
const main = document.querySelector("main");

if (main) {
  createRoot(main).render(
    theme ? (
      <DesignProvider theme={theme}>
        <Workspace bridge={bridge} />
      </DesignProvider>
    ) : (
      <Workspace bridge={bridge} />
    ),
  );
}
