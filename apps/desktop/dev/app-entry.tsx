import "../src/renderer-csp.ts";
import "../src/app.css";
import { createRoot } from "react-dom/client";
import type { DesktopBridge } from "../src/access.ts";
import { Workspace } from "../src/workspace-ui.tsx";
import { createInitialMockBridge } from "./mock-bridge.ts";

const bridge = (window as { koto?: DesktopBridge }).koto ?? createInitialMockBridge();
const main = document.querySelector("main");

if (main) {
  createRoot(main).render(<Workspace bridge={bridge} />);
}
