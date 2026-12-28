import { PlatformError } from "@lydie/platform";
import type { OperatingSystem, Platform, UpdateState, WindowState } from "@lydie/platform";

import { version } from "../package.json";
import { secretKey } from "./api-url.ts";
import { createWebDownloads } from "./downloads.ts";

// The browser's Platform: no folder access (OPFS-only "private local workspace"), one window,
// native browser frame.
function detectOs(): OperatingSystem {
  const ua = navigator.userAgent;
  if (/Mac|iPhone|iPad/.test(ua)) return "macos";
  if (/Windows/.test(ua)) return "windows";
  if (/Linux|X11/.test(ua)) return "linux";
  return "other";
}

const WINDOW_STATE: WindowState = {
  focused: true,
  maximized: false,
  fullscreen: false,
  titleBar: { style: "native", height: 0, insetLeft: 0, insetRight: 0 },
  cornerRadius: 0,
};

const UPDATER: UpdateState = { status: "disabled", reason: "The web app updates on reload." };

export function createWebPlatform(): Platform {
  const os = detectOs();
  const unsupported = () =>
    Promise.reject(new PlatformError("unavailable", "Not available in the browser"));
  return {
    capabilities: { os, customTitleBar: false, updater: false, browserTab: true },
    app: {
      name: "Lydie",
      // The same as the desktop app's (Settings → About, bug reports).
      version,
      os,
      arch: "web",
      locale: navigator.language,
      packaged: false,
    },
    scope: { kind: "none" },
    folders: { pick: async () => null, recent: async () => [], forget: async () => {} },
    dialogs: {
      async saveFile(options) {
        const blob = new Blob([options.content as BlobPart]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = options.defaultName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
      },
    },
    windows: {
      id: "main",
      state: () => WINDOW_STATE,
      onStateChange: () => () => {},
      setTitle: (title) => {
        document.title = title;
      },
      close: () => window.close(),
      open: unsupported,
    },
    menus: { onAction: () => () => {} },
    secrets: {
      get: async (key) => localStorage.getItem(secretKey(key)),
      set: async (key, value) => localStorage.setItem(secretKey(key), value),
      delete: async (key) => localStorage.removeItem(secretKey(key)),
    },
    updater: {
      state: () => UPDATER,
      onStateChange: () => () => {},
      check: async () => {},
      download: async () => {},
      restartToUpdate: () => {},
    },
    services: null,
    downloads: createWebDownloads(),
    // Only http(s) and mailto, as the desktop shell's checkExternalUrl.
    async openExternal(url) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return;
      }
      if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) return;
      window.open(parsed.href, "_blank", "noopener,noreferrer");
    },
  };
}
