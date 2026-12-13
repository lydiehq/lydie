// Mounts a page of the extension, in the system's light or dark theme.
import "./styles.css";

import type { ReactNode } from "react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

export function mount(node: ReactNode) {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => document.documentElement.classList.toggle("dark", dark.matches);
  apply();
  dark.addEventListener("change", apply);
  createRoot(document.getElementById("root")!).render(<StrictMode>{node}</StrictMode>);
}
