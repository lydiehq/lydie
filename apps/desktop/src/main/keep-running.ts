// "Keep Lydie running when its windows are closed" (Windows and Linux; Electron-free, unit-tested).
// While it is on, a tray icon shows and closing the last window leaves the app running. The icon is
// the only sign of a windowless app, so without one the app quits with its last window, as it does
// with the setting off. macOS never has the icon: the Dock keeps the app there.

// The tray menu's actions, also what a click on the icon runs ("open").
export type TrayActions = {
  // Brings the last window forward, or reopens the last workspace.
  open: () => void;
  newWindow: () => void;
  quickCapture: () => void;
  quit: () => void;
};

export type TrayMenuItem =
  | { type: "separator" }
  | { label: string; action: keyof TrayActions; accelerator?: string };

// `quickCapture`: the shortcut that is registered, or null when there is none.
export function trayMenu(quickCapture: string | null): TrayMenuItem[] {
  return [
    { label: "Open Lydie", action: "open" },
    { label: "New window", action: "newWindow" },
    {
      label: "Quick capture",
      action: "quickCapture",
      ...(quickCapture ? { accelerator: quickCapture } : {}),
    },
    { type: "separator" },
    { label: "Quit Lydie", action: "quit" },
  ];
}

export const supportsKeepRunning = (platform: NodeJS.Platform) =>
  platform === "win32" || platform === "linux";

export type TrayHandle = {
  setMenu(items: TrayMenuItem[]): void;
  destroy(): void;
};

export type KeepRunningOptions = {
  platform: NodeJS.Platform;
  // The saved setting.
  enabled: boolean;
  save(enabled: boolean): void;
  // Throws when the system has no tray.
  createTray(): TrayHandle;
  quickCapture(): string | null;
  hasWindows(): boolean;
  quit(): void;
};

export class KeepRunning {
  private tray: TrayHandle | null = null;

  constructor(private readonly options: KeepRunningOptions) {
    if (options.enabled) this.show();
  }

  // On and in effect: a saved "on" whose icon could not be made counts as off.
  enabled(): boolean {
    return this.tray !== null;
  }

  // Applies at once. False, staying off, when the icon cannot be made.
  setEnabled(enabled: boolean): boolean {
    if (enabled && !this.show()) return false;
    this.options.save(enabled);
    if (!enabled) {
      this.dispose();
      // Nothing would show that the app still runs.
      if (!this.options.hasWindows()) this.options.quit();
    }
    return true;
  }

  // The last window closed.
  quitsWithLastWindow(): boolean {
    return this.options.platform !== "darwin" && this.tray === null;
  }

  // The quick-capture shortcut changed.
  refreshMenu(): void {
    this.tray?.setMenu(trayMenu(this.options.quickCapture()));
  }

  dispose(): void {
    this.tray?.destroy();
    this.tray = null;
  }

  private show(): boolean {
    if (this.tray) return true;
    if (!supportsKeepRunning(this.options.platform)) return false;
    try {
      this.tray = this.options.createTray();
      this.refreshMenu();
      return true;
    } catch (error) {
      console.warn("[lydie] could not show the tray icon", error);
      this.dispose();
      return false;
    }
  }
}
