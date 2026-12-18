import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Desktop } from "../../src/design/entry.tsx";

function App() {
  const [epoch, set] = useState(0);
  return <Desktop key={epoch} reset={() => set(epoch + 1)} />;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
