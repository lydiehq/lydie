import { config } from "zod/mini";

import { encodeMessage } from "../../src/editor/protocol.ts";
import type { ToNativeMessage } from "../../src/editor/protocol.ts";
import "./editor.css";
import { mountEditor } from "./mount-editor.tsx";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(data: string): void };
  }
}

// The page's Content-Security-Policy has no eval, which Zod would otherwise try for speed.
config({ jitless: true });

const post = (message: ToNativeMessage) =>
  window.ReactNativeWebView?.postMessage(encodeMessage(message));

window.addEventListener("error", (event) => {
  // Not a fault: the browser put an observer off to the next frame. WebKit hides what went wrong in
  // a page from a file, this included ("Script error."), so what can fail here is also caught where
  // it happens.
  if (event.message.startsWith("ResizeObserver loop") || event.message === "Script error.") return;
  post({ type: "error", message: event.message });
});
window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  post({ type: "error", message: reason instanceof Error ? reason.message : String(reason) });
});

mountEditor(document.getElementById("root")!, post);
