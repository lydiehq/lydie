// The system-wide quick-capture shortcut (Electron `globalShortcut`). The OS API is injected so
// this runs in unit tests without Electron.
import { DEFAULT_QUICK_CAPTURE, isAccelerator, PlatformError } from "@lydie/platform";

export type ShortcutBackend = {
  // Electron's `globalShortcut.register`: false when another app holds it. May throw on syntax
  // Electron rejects.
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
};

const ALIASES: Record<string, string> = {
  cmd: "command",
  ctrl: "control",
  cmdorctrl: "commandorcontrol",
  option: "alt",
  meta: "super",
};

// "Ctrl+Shift+K" and "shift+control+k" are the same shortcut.
export function acceleratorKey(accelerator: string): string {
  const parts = accelerator.toLowerCase().split("+");
  const key = parts.pop() ?? "";
  const modifiers = parts.map((p) => ALIASES[p] ?? p).sort();
  return [...modifiers, key].join("+");
}

// The shortcut to register at start (null: none); `saved` is undefined until the person chose. A
// Wayland desktop asks before it gives an app a shortcut (`asks`), which must not be the first
// thing someone sees of Lydie: a new profile there starts without one, to be set in Settings.
export function quickCaptureAtStart(
  saved: string | null | undefined,
  { firstRun, asks }: { firstRun: boolean; asks: boolean },
): string | null {
  if (saved !== undefined) return saved;
  return firstRun && asks ? null : DEFAULT_QUICK_CAPTURE;
}

export class ShortcutRegistry {
  private quick: string | null = null;

  constructor(
    private readonly backend: ShortcutBackend,
    private readonly onQuickCapture: () => void,
  ) {}

  quickCapture(): string | null {
    return this.quick;
  }

  // Switches the quick-capture shortcut; false (keeping the current one) when it is taken.
  setQuickCapture(accelerator: string | null): boolean {
    if (accelerator !== null && !isAccelerator(accelerator)) {
      throw new PlatformError("invalid-argument", `Not a shortcut: ${accelerator}`);
    }
    if (accelerator !== null && this.quick !== null) {
      if (acceleratorKey(accelerator) === acceleratorKey(this.quick)) return true;
    }
    if (accelerator !== null) {
      let ok = false;
      try {
        ok = this.backend.register(accelerator, () => this.onQuickCapture());
      } catch {
        // Syntax Electron rejects: as taken.
      }
      if (!ok) return false;
    }
    if (this.quick !== null) this.backend.unregister(this.quick);
    this.quick = accelerator;
    return true;
  }

  dispose(): void {
    if (this.quick !== null) this.backend.unregister(this.quick);
    this.quick = null;
  }
}
