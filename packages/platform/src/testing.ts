import { PlatformError } from "./errors.ts";
import { createLocalServiceChannel } from "./services.ts";
import type { LocalServiceChannel } from "./services.ts";
import { DEFAULT_QUICK_CAPTURE, isAccelerator } from "./shortcuts.ts";
import type {
  Capabilities,
  FolderRef,
  Platform,
  RecentFolder,
  TrackpadScroll,
  UpdateState,
  WindowRoute,
  WindowState,
  WorkspaceScope,
} from "./types.ts";

export type TestPlatformOptions = {
  scope?: WorkspaceScope;
  capabilities?: Partial<Capabilities>;
  // What `folders.pick()` resolves.
  pickFolder?: FolderRef | null;
  recent?: RecentFolder[];
  // `windows.initialRoute` of this window.
  initialRoute?: WindowRoute | null;
};

// Hooks for driving the fake from a test and inspecting what the app did.
export type TestPlatformControls = {
  // Sends a trackpad scroll event to `trackpad` listeners (with `capabilities.trackpad`).
  trackpadScroll(event: TrackpadScroll): void;
  // The last `windows.setTitle`.
  readonly title: string;
};

export type TestPlatform = Omit<Platform, "services"> & {
  readonly services: LocalServiceChannel;
  readonly test: TestPlatformControls;
};

const WINDOW_STATE: WindowState = {
  focused: true,
  maximized: false,
  fullscreen: false,
  titleBar: { style: "native", height: 0, insetLeft: 0, insetRight: 0 },
  cornerRadius: 0,
};

const UPDATE_STATE: UpdateState = { status: "disabled", reason: "Test platform" };

// An in-memory `Platform` for unit and component tests.
export function createTestPlatform(options: TestPlatformOptions = {}): TestPlatform {
  const scope: WorkspaceScope = options.scope ?? { kind: "none" };
  const capabilities: Capabilities = {
    os: "other",
    customTitleBar: false,
    updater: false,
    ...options.capabilities,
  };
  const trackpadListeners = new Set<(event: TrackpadScroll) => void>();
  const secrets = new Map<string, string>();
  let recent = [...(options.recent ?? [])];
  let quickCapture: string | null = DEFAULT_QUICK_CAPTURE;
  let keepRunning = false;
  let title = "";

  return {
    capabilities,
    app: {
      name: "Lydie",
      version: "0.0.0-test",
      os: capabilities.os,
      arch: "test",
      locale: "en-US",
      packaged: false,
    },
    scope: Object.freeze(scope),
    folders: {
      async pick() {
        return options.pickFolder ?? null;
      },
      async recent() {
        return recent;
      },
      async forget(id) {
        recent = recent.filter((entry) => entry.id !== id);
      },
    },
    dialogs: {
      async saveFile() {
        return false;
      },
    },
    windows: {
      id: "test-window",
      state: () => WINDOW_STATE,
      onStateChange: () => () => {},
      setTitle(next) {
        title = next;
      },
      close() {},
      async open() {},
      initialRoute: options.initialRoute ?? null,
    },
    trackpad: capabilities.trackpad
      ? {
          onScroll(listener) {
            trackpadListeners.add(listener);
            return () => trackpadListeners.delete(listener);
          },
        }
      : null,
    shortcuts: {
      async quickCapture() {
        return quickCapture;
      },
      async setQuickCapture(accelerator) {
        if (accelerator !== null && !isAccelerator(accelerator)) {
          throw new PlatformError("invalid-argument", `Not a shortcut: ${accelerator}`);
        }
        quickCapture = accelerator;
        return true;
      },
    },
    keepRunning:
      capabilities.os === "windows" || capabilities.os === "linux"
        ? {
            async state() {
              return { enabled: keepRunning, trayCertain: capabilities.os === "windows" };
            },
            async setEnabled(enabled) {
              keepRunning = enabled;
              return true;
            },
          }
        : null,
    menus: { onAction: () => () => {} },
    secrets: {
      async get(key) {
        return secrets.get(key) ?? null;
      },
      async set(key, value) {
        secrets.set(key, value);
      },
      async delete(key) {
        secrets.delete(key);
      },
    },
    updater: {
      state: () => UPDATE_STATE,
      onStateChange: () => () => {},
      async check() {},
      async download() {},
      restartToUpdate() {},
    },
    services: createLocalServiceChannel(),
    async openExternal() {},
    setColorScheme() {},
    test: {
      trackpadScroll(event) {
        for (const listener of trackpadListeners) listener(event);
      },
      get title() {
        return title;
      },
    },
  };
}
