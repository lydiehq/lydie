import type { SchemeMessage } from "./toolbar-icon.ts";

const dark = matchMedia("(prefers-color-scheme: dark)");

function report(): void {
  const message: SchemeMessage = { type: "scheme", dark: dark.matches };
  void chrome.runtime.sendMessage(message);
}

dark.addEventListener("change", report);
report();
