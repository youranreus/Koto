import "./renderer-csp.ts";
import "./app.css";
import { createRoot } from "react-dom/client";
import type { DesktopBridge } from "./access.ts";
import { Workspace } from "./workspace-ui.tsx";

declare global {
  interface Window {
    koto: DesktopBridge;
  }
}

const main = document.querySelector("main");
if (main) createRoot(main).render(<Workspace bridge={window.koto} />);
