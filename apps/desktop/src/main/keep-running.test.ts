import { describe, expect, it, spyOn } from "bun:test";

import { KeepRunning, trayMenu } from "./keep-running.ts";
import type { KeepRunningOptions, TrayMenuItem } from "./keep-running.ts";

function setup(options: Partial<KeepRunningOptions> = {}) {
  const log = {
    menus: [] as TrayMenuItem[][],
    icons: 0,
    saved: [] as boolean[],
    quits: 0,
  };
  const keepRunning = new KeepRunning({
    platform: "win32",
    enabled: false,
    save: (enabled) => log.saved.push(enabled),
    createTray: () => {
      log.icons++;
      return { setMenu: (items) => log.menus.push(items), destroy: () => log.icons-- };
    },
    quickCapture: () => null,
    hasWindows: () => true,
    quit: () => log.quits++,
    ...options,
  });
  return { keepRunning, log };
}

describe("the tray menu", () => {
  it("shows the quick-capture shortcut only when there is one", () => {
    const capture = (shortcut: string | null) =>
      trayMenu(shortcut).find((item) => "action" in item && item.action === "quickCapture");
    expect(capture(null)).not.toHaveProperty("accelerator");
    expect(capture("Alt+Shift+K")).toMatchObject({ accelerator: "Alt+Shift+K" });
  });

  it("follows a changed shortcut", () => {
    let shortcut: string | null = "Alt+K";
    const { keepRunning, log } = setup({ enabled: true, quickCapture: () => shortcut });
    shortcut = null;
    keepRunning.refreshMenu();
    expect(log.menus).toEqual([trayMenu("Alt+K"), trayMenu(null)]);
  });
});

describe("KeepRunning", () => {
  it("off: no icon, and the app quits with its last window, except on macOS", () => {
    for (const platform of ["win32", "linux", "freebsd"] as const) {
      const { keepRunning, log } = setup({ platform });
      expect(log.icons).toBe(0);
      expect(keepRunning.quitsWithLastWindow()).toBe(true);
    }
    expect(setup({ platform: "darwin" }).keepRunning.quitsWithLastWindow()).toBe(false);
  });

  it("switches at once, with one icon however often it is turned on", () => {
    const { keepRunning, log } = setup({ platform: "linux" });
    expect(keepRunning.setEnabled(true)).toBe(true);
    expect(keepRunning.setEnabled(true)).toBe(true);
    expect(log.icons).toBe(1);
    expect(keepRunning.quitsWithLastWindow()).toBe(false);
    keepRunning.setEnabled(false);
    expect(log.icons).toBe(0);
    expect(keepRunning.quitsWithLastWindow()).toBe(true);
    expect(log.saved).toEqual([true, true, false]);
    expect(log.quits).toBe(0);
  });

  it("quits when it is turned off with no window open", () => {
    const { keepRunning, log } = setup({ enabled: true, hasWindows: () => false });
    keepRunning.setEnabled(false);
    expect(log.quits).toBe(1);
  });

  it("never makes an icon on macOS", () => {
    const { keepRunning, log } = setup({ platform: "darwin", enabled: true });
    expect(keepRunning.setEnabled(true)).toBe(false);
    expect(log.icons).toBe(0);
  });

  it("behaves as off when the icon cannot be made", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const { keepRunning, log } = setup({
      enabled: true,
      createTray: () => {
        throw new Error("no tray");
      },
    });
    expect(keepRunning.enabled()).toBe(false);
    expect(keepRunning.quitsWithLastWindow()).toBe(true);
    expect(keepRunning.setEnabled(true)).toBe(false);
    expect(log.saved).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
