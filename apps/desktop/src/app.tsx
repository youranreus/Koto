import "./renderer-csp.ts";
import "./app.css";
import { createRoot } from "react-dom/client";
import type { DesktopBridge } from "./access.ts";
import Desktop from "./desktop/desktop.tsx";

declare global {
  interface Window {
    koto: DesktopBridge;
  }
}

const main = document.querySelector("main");
if (main) createRoot(main).render(<Desktop bridge={window.koto} runtime="production" />);
